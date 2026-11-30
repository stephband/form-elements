/**
<storage-select>

A select menu for saving data to localStorage.

## Import

Import and register the `<select is="storage-select">` custom element, upgrading
any instances already in the DOM:

```js
import StorageSelect from './build/storage-select.js';
```

## Use

You can now author `<select is="storage-select">` elements in your HTML. By
default the element shows a menu of all data contained in localStorage:

```html
<select is="storage-select"></select>
```

The `prefix` attribute makes `<select is="storage-select">` show only data whose
`localStorage` key begins with the given prefix:

```html
<select is="storage-select" prefix="setting/"></select>
```

When an item in the menu is selected `<select is="storage-select">` emits a
`"change"` event, its `.value` property is the (unprefixed) key and its `.data`
property is the corresponding data read from localStorage and parsed as JSON.
**/



import byAlphabet    from 'fn/by-alphabet.js';
import noop          from 'fn/noop.js';
import overload      from 'fn/overload.js';
import Signal        from 'fn/signal.js';
import slugify       from 'fn/slugify.js';
import create        from 'dom/create.js';
import element       from 'dom/element.js';
import events        from 'dom/events.js';
import requestDialog from 'dom/request-dialog.js';
import updateNodes   from 'dom/update-nodes.js';
import { createObjectAttribute, createStringAttribute } from 'dom/element/create-attribute.js';
import {
    addRecentFile,
    getRecentFile,
    getRecentFiles,
    readFileHandle,
    removeRecentFile,
    writeFileHandle
} from './indexed-db.js';
//import createStringProperty from 'dom/element/create-string-property.js';

const rextension = /\.\w{1,8}$/;

const isTopWindow = (() => {
    // Test that we are not running in an iframe
    try { return window.self === window.top; }
    catch(e) { return false; }
})();

// Storing and overwriting disk file handles requires File System Access + IndexedDB
const isFileSystem = Boolean(
    isTopWindow
    && window.showSaveFilePicker
    && typeof indexedDB !== 'undefined'
);

let anchor = 0;

function remove(node) {
    node.remove();
}

function downloadAs(filename, data) {
    // Create blob from json
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });

    // Create the blob URL
    const url = URL.createObjectURL(blob);

    // Create the `<a download>` element and append it invisibly.
    const a = document.createElement('a');
    a.href     = url;
    a.download = filename;
    a.hidden   = true;
    document.body.append(a);

    // Programmatically click the element.
    a.click();

    // Revoke the blob URL and remove the element.
    setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
    }, 1000);
}

function uploadFrom() {
    return new Promise((resolve) => {
        // Create hidden `<input type="file">` accepting JSON
        const input  = document.createElement('input');
        input.type   = 'file';
        input.accept = '.json,application/json';
        input.hidden = true;
        document.body.append(input);

        const cleanup = (file) => {
            input.remove();
            resolve(file || null);
        };

        // Resolve with chosen File, or null when the OS picker is cancelled
        input.addEventListener('change', () => cleanup(input.files && input.files[0]), { once: true });
        input.addEventListener('cancel', () => cleanup(null), { once: true });
        input.click();
    });
}

async function openFrom(id) {
    // Pick a JSON file and return its FileSystemFileHandle
    const [file] = await window.showOpenFilePicker({
        id,
        types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }]
    });
    return file;
}

async function saveAs(filename, data, id) {
    // create a new handle
    const file = await window.showSaveFilePicker({ id, suggestedName: filename });
    // create a FileSystemWritableFileStream to write to
    const writable = await file.createWritable();
    // write to file
    await writable.write(JSON.stringify(data, null, 2));
    // close the file and write the contents to disk.
    await writable.close();
    return file;
}

function insertFileOption(select, record) {
    const marker = record && select.querySelector('[name="filesystem"]');
    if (!marker) return;
    // Keep the opened/saved file visible at the top of the filesystem list
    const existing = select.querySelector(`option[value="$file:${ record.id }"]`);
    if (existing) existing.textContent = record.name;
    marker.after(existing || create('option', { value: '$file:' + record.id, text: record.name }));
}

function restoreSelection(select, internals) {
    const name = internals.$name.value;
    const file = internals.$file.value;
    select.value =
        (file && select.querySelector(`option[value="$file:${ file.id }"]`)) ? '$file:' + file.id :
        name ? select.prefix + name :
        '' ;
}

function triggerChange(select, internals) {
    // Re-dispatch input/change once async file data is ready
    internals.reading = true;
    try {
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    finally {
        internals.reading = false;
    }
}

async function openRecentFile(select, internals, id) {
    const record = await getRecentFile(id);
    if (!record) {
        restoreSelection(select, internals);
        return;
    }

    let data;
    try {
        data = await readFileHandle(record.handle);
    }
    catch (err) {
        // Prune dead handles when the file has been moved or deleted on disk
        if (err && err.name === 'NotFoundError') {
            await removeRecentFile(id);
            const option = select.querySelector(`option[value="$file:${ id }"]`);
            if (option) option.remove();
            if (internals.$file.value && internals.$file.value.id === id) internals.$file.value = null;
        }
    }

    // Permission denied by user: restore prior selection quietly
    if (data === undefined) {
        restoreSelection(select, internals);
        return;
    }
console.log('RECORD', record);
    // Update state and notify listeners now that async file data is ready
    const handle = record.handle;
    const { $data, $file, $name } = internals;
    $name.value = handle.name.replace(rextension, '');
console.log($name.value);
    $file.value = record;
    $data.value = data;
    select.value = '$file:' + record.id;

    triggerChange(select, internals);
}

async function showDialog(select, internals, id) {
    const { $data, $file, $name } = internals;

    // Set position anchor
    const anchorname =  '--storage-select-anchor-' + (++anchor);
    select.style['anchor-name'] = anchorname;

    // Wait for "name" input of dialog form
    const userInput = await requestDialog(id, { name: $name.value }, anchorname, select.getRootNode());
    if (!userInput || !userInput.name) {
        restoreSelection(select, internals);
        return;
    }

    // Store
    const name = userInput.name;
    const key  = select.prefix + name;
    localStorage.setItem(key, JSON.stringify($data.value));

    // Create an option for key so that select.value may be set
    if (!select.querySelector('option[value="' + CSS.escape(key) + '"]')) {
        let marker = select.querySelector('[name="storage"]')
            || select.children[select.children.length - 1] ;

        // Generate options for inserted values
        let option;
        // Scan through options until we find a place to insert alphabetically
        while ((option = marker.nextElementSibling) && option.value && byAlphabet(option.value, key) < 0) {
            marker = option;
        }

        // Insert new option
        marker.after(create('option', {
            value: key,
            text: name
        }));
    }

    // Update state and clear any active disk file handle
    $name.value  = name;
    $file.value  = null;
    //$data.value = data;
    select.value = key;
}

export default element('<select is="storage-select">', {
    construct: function(shadow, internals) {
        // Track active FileSystemFileHandle record for $save / filesystem
        const $data = internals.$data = Signal.of(null);
        const $file = internals.$file = Signal.of(null);
        const $name = internals.$name = Signal.of();
        internals.reading = false;

        // Block change events following input events
        let handled = false;

        function markAsHandled(e) {
            handled = true;
            e.stopImmediatePropagation();
        }

        events('change', this).each((e) => {
            if (!handled) return;
            handled = false;
            // Return select to default state
            this.value = '';
            e.stopImmediatePropagation();
        });

        // Option has been chosen, intercept special values
        events('input', this).each(overload((e) => e.target.value, {
            '': noop,

            '$copy': async (e) => {
                markAsHandled(e);

                const text = JSON.stringify(this.data, null, 4);
                await navigator.clipboard.writeText(text)
                .then(() => { console.log('Copied JSON to clipboard'); })
                .catch((error) => { console.log(`Copy failed: ${ error.message }`); });
            },

            '$store': async (e) => {
                markAsHandled(e);

                // If there is no current name open the Store As dialog
                if (!$name.value) {
                    // Find dialog in local root or fallback to dialog in document
                    const id = this.getAttribute('storeasdialog');
                    await showDialog(this, internals, id);
                    // Return select to default state
                    //this.value = '';
                    return;
                }
                // Compose name
                const key = this.prefix + $name.value;
                // Save under the current name
                localStorage.setItem(key, JSON.stringify(this.data));
                // Reselect the current option
                this.value = '';
            },

            '$store-as': async (e) => {
                markAsHandled(e);

                // Return select to default state?
                this.value = '';
                // Find dialog in local root or fallback to dialog in document
                const id = this.getAttribute('storeasdialog');
                await showDialog(this, internals, id);
                // Return select to default state
                //this.value = '';
            },

            '$delete': (e) => {
                markAsHandled(e);

                // Remove data from localStorage
                const key = this.prefix + $name.value;
                localStorage.removeItem(key);
                // Remove option
                this.querySelector(`[value="${ CSS.escape(key) }"]`).remove();
                // Select default option
                this.value  = '';
            },

            '$open': async (e) => {
                markAsHandled(e);

                // Use the FileSystem API if available
                if (isTopWindow && window.showOpenFilePicker) {
                    try {
                        const handle = await openFrom(slugify(this.prefix).slice(0, 32));
                        const data   = await readFileHandle(handle);

                        // No file data
                        if (data === undefined || data === null) {
                            console.log(`<storage-select> File contains no data (${ data })`);
                            restoreSelection(this, internals);
                            return;
                        }

                        const record = await addRecentFile(this.prefix, handle);
                        insertFileOption(this, record);
                        $name.value = handle.name.replace(rextension, '');
                        $file.value = record;
                        $data.value = data;
                        restoreSelection(this, internals);
                        triggerChange(this, internals);
                        return;
                    }
                    catch (error) {
                        if (!error || error.name !== 'AbortError') throw error;
                        restoreSelection(this, internals);
                        return;
                    }
                }

                // Fall back to a hidden `<input type="file">`
                const file = await uploadFrom();
                if (!file) {
                    restoreSelection(this, internals);
                    return;
                }

                const data = JSON.parse(await file.text());
                $data.value = data;
                $file.value = null;
                $name.value = file.name.replace(rextension, '');
                this.value  = '';
                triggerChange(this, internals);
            },

            '$save': async (e) => {
                markAsHandled(e);

                // Overwrite active file handle in place when available
                if ($file.value) {
                    try { await writeFileHandle($file.value.handle, $data.value); }
                    catch (err) { if (!err || err.name !== 'AbortError') throw err; }
                }

                // Restore menu selection
                restoreSelection(this, internals);
            },

            '$save-as': async (e) => {
                markAsHandled(e);

                const current   = $file.value;
                const suggested = ($name.value || (current && current.name.replace(/\.json$/i, '')) || 'untitled') + '.json';

                // Use the FileSystem API if available
                if (isTopWindow && window.showSaveFilePicker) {
                    try {
                        const handle = await saveAs(suggested, $data.value, slugify(this.prefix).slice(0, 32));
                        const record = await addRecentFile(this.prefix, handle);
                        if (record) {
                            insertFileOption(this, record);
                            $name.value = '';
                            $file.value = record;
                        }
                    }
                    catch (error) {
                        if (!error || error.name !== 'AbortError') throw error;
                    }
                }
                // Fall back to an automatically clicked download link
                else {
                    downloadAs(suggested, this.data);
                }

                // Restore menu to active stored item or recent file
                restoreSelection(this, internals);
            },

            default: (e) => {
                // Pass through synthetic events re-dispatched after async file reads
                if (internals.reading) return;

                // Selected a recent file handle stored in IndexedDB
                if (this.value.startsWith('$file:')) {
                    markAsHandled(e);
                    openRecentFile(this, internals, Number(this.value.slice(6)));
                    return;
                }

                // Selecting anything other than a file clears filesystem handle
                $file.value = null;

                // If a prefixed option is selected...
                if (this.value.startsWith(this.prefix)) {
                    // Get it from storage...
                    const json = localStorage.getItem(this.value);
                    // And parse it as data
                    $data.value = JSON.parse(json);
                    // Get name from storage key minus prefix
                    $name.value = this.value.slice(this.prefix.length);
                }
                else {
                    $data.value = null;
                    $name.value = null;
                }

                const key = this.value;

                // Split key by group:token
                const [group, token] = key.split('/');
                if (token === undefined) return;
                // Find all options belonging to the same group
                e.target
                .querySelectorAll(`[value^="${ group }/"]`)
                .forEach((option) => {
                    // Remove tick
                    option.textContent = option.textContent.replace(' ✓', '');
                    // Add tick to option whose value ends with token
                    if (option.value.endsWith(token)) option.textContent += ' ✓';
                });

                this.value = '';
            }
        }));

        // Update list of items from localStorage when select is focused
        events('focus', this).each(() => {
            const prefix = this.prefix;
            const values = Object
                .keys(localStorage)
                .filter((key) => key.startsWith(prefix))
                .sort(byAlphabet);

            const marker = this.querySelector('[name="storage"]');
            if (marker) updateNodes(values, this, marker.nextElementSibling,
                // Create node from object
                (value) => create('option', { value: value, text: value.slice(prefix.length) }),
                // Match node to object
                (node, value) => node.value === value,
                // Detect whether node belongs to collection
                (node) => node.value && node.value.startsWith(prefix)
            );

            // Populate recently saved FileSystemFileHandles from IndexedDB when marker is present
            const recent = this.querySelector('[name="filesystem"]');
            if (recent && isFileSystem) getRecentFiles(prefix).then((files) => {
                updateNodes(files, this, recent.nextElementSibling,
                    // Create node from recent file record
                    (file) => create('option', { value: '$file:' + file.id, text: file.name }),
                    // Match node to record
                    (node, file) => node.value === '$file:' + file.id,
                    // Detect whether node belongs to recent files collection
                    (node) => node.value && node.value.startsWith('$file:')
                );
            });
        });
    },

    connect: function(shadow, internals) {
        const { $data, $file, $name } = internals;

        // Remove $save and filesystem when we have no access to filesystem handles
        if (!isFileSystem) {
            this
            .querySelectorAll('option[value="$save"], [name="filesystem"]')
            .forEach(remove);
        }

        // Select default option and update state
        //$file.value = null;
        //$name.value = '';
        //this.value = '';

        // Return array of render signals
        return [
            // Respond to data, file and name updates
            Signal.tick(() => {
                const data = $data.value;
                const file = $file.value;
                const name = $name.value;
                // Disable $copy when data is not available
                const copyOption = this.querySelector('[value="$copy"]');
                if (copyOption) copyOption.disabled = !data;
                // Disable $save-as when data is not available
                const saveAsOption = this.querySelector('[value="$save-as"]');
                if (saveAsOption) saveAsOption.disabled = !data;
                // Disable $store-as when data is not available
                const storeAsOption = this.querySelector('[value="$store-as"]');
                if (storeAsOption) storeAsOption.disabled = !data;
                // Disable $store when data or name are not available
                const storeOption = this.querySelector('[value="$store"]');
                if (storeOption) storeOption.disabled = !(data && name);
                // Disable $delete when data or name are not available
                const deleteOption = this.querySelector('[value="$delete"]');
                if (deleteOption) deleteOption.disabled = !(data && name);
                // Disable $save when storage$file is not available
                const saveOption = this.querySelector('[value="$save"]');
                if (saveOption) saveOption.disabled = !(data && file);
            })
        ];
    }
}, {
    // Reserve the prefix '$' for internal use
    storeasdialog: createStringAttribute('storeasdialog', ''),

    // Reserve the prefix '$' for internal use
    prefix: createStringAttribute('prefix', '', (string) => {
        if (/^\$/.test(string)) throw new Error('<storage-select> prefix may not start with "$"');
        return string;
    }),

    // Declare filename property
    //filename: createStringAttribute('filename'),

    // Data is the parsed data object from storage
    data:     createObjectAttribute('data')
}, 'stephen.band/form-elements/storage-select/');
