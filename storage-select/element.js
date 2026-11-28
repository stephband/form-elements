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

const isTopWindow = (() => {
    // Test that we are not running in an iframe
    try { return window.self === window.top; }
    catch(e) { return false; }
})();

let anchor = 0;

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
    const file = internals.$file.value;
    select.value = select.filename ? select.prefix + select.filename :
        (file && select.querySelector(`option[value="$file:${ file.id }"]`)) ? '$file:' + file.id :
        '' ;
}

function dispatchLoaded(select, internals) {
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
        restoreSelection(select, internals);
        return;
    }

    // Permission denied by user: restore prior selection quietly
    if (data === undefined) {
        restoreSelection(select, internals);
        return;
    }

    // Update state and notify listeners now that async file data is ready
    select.filename       = '';
    internals.$file.value = record;
    select.data           = data;
    select.value          = '$file:' + record.id;
    dispatchLoaded(select, internals);
}

async function showDialog(select, internals, id) {
    // Set position anchor
    const anchorname =  '--storage-select-anchor-' + (++anchor);
    select.style['anchor-name'] = anchorname;

    // Wait for "name" input of dialog form
    const userInput = await requestDialog(id, select.getRootNode(), anchorname);
    if (!userInput || !userInput.name) {
        restoreSelection(select, internals);
        return;
    }

    // Store
    const name = userInput.name;
    const key  = select.prefix + name;
    localStorage.setItem(key, JSON.stringify(select.data));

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
    internals.$file.value = null;
    select.value          = key;
    select.filename       = name;
}

export default element('<select is="storage-select">', {
    construct: function(shadow, internals) {
        // Track active FileSystemFileHandle record for $save / filesystem
        internals.$file   = Signal.of(null);
        internals.reading = false;

        // Block change events following input events
        let handled = false;

        // Option has been chosen, intercept special values
        events('input', this).each(overload((e) => e.target.value, {
            '': noop,

            '$store': async (e) => {
                // Mark as handled
                handled = true;
                e.stopImmediatePropagation();
                // If there is no current name open the Store As dialog
                if (!this.filename) {
                    // Return select to default state
                    this.value = '';
                    // Find dialog in local root or fallback to dialog in document
                    const id = this.getAttribute('storeasdialog');
                    await showDialog(this, internals, id);
                    // Return select to default state
                    //this.value = '';
                    return;
                }
                // Compose name
                const key = this.prefix + this.filename;
                // Save under the current name
                localStorage.setItem(key, JSON.stringify(this.data));
                // Reselect the current option
                this.value = key;
            },

            '$store-as': async (e) => {
                // Mark as handled
                handled = true;
                e.stopImmediatePropagation();
                // Return select to default state?
                this.value = '';
                // Find dialog in local root or fallback to dialog in document
                const id = this.getAttribute('storeasdialog');
                await showDialog(this, internals, id);
                // Return select to default state
                //this.value = '';
            },

            '$delete': (e) => {
                // Mark as handled
                handled = true;
                e.stopImmediatePropagation();
                // Remove data from localStorage
                const key = this.prefix + this.filename;
                localStorage.removeItem(key);
                // Remove option
                this.querySelector(`[value="${ CSS.escape(key) }"]`).remove();
                // Select default option
                this.filename = this.value = '';
            },

            '$open': async (e) => {
                // Mark as handled while async file picker runs
                handled = true;
                e.stopImmediatePropagation();

                // Use the FileSystem API if available
                if (isTopWindow && window.showOpenFilePicker) {
                    try {
                        const handle = await openFrom(slugify(this.prefix).slice(0, 32));
                        const data   = await readFileHandle(handle);
                        if (data === undefined) {
                            restoreSelection(this, internals);
                            return;
                        }
                        const record = await addRecentFile(this.prefix, handle);
                        insertFileOption(this, record);
                        this.filename         = '';
                        internals.$file.value = record;
                        this.data             = data;
                        restoreSelection(this, internals);
                        dispatchLoaded(this, internals);
                        return;
                    }
                    catch (err) {
                        if (!err || err.name !== 'AbortError') throw err;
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
                this.filename         = '';
                internals.$file.value = null;
                this.data             = data;
                this.value            = '';
                dispatchLoaded(this, internals);
            },

            '$save': async (e) => {
                // Mark as handled
                handled = true;
                e.stopImmediatePropagation();
                // Overwrite active file handle in place when available
                const file = internals.$file.value;
                if (file) {
                    try { await writeFileHandle(file.handle, this.data); }
                    catch (err) { if (!err || err.name !== 'AbortError') throw err; }
                }
                // Restore menu selection
                restoreSelection(this, internals);
            },

            '$save-as': async (e) => {
                // Mark as handled
                handled = true;
                e.stopImmediatePropagation();
                const current   = internals.$file.value;
                const suggested = (this.filename || (current && current.name.replace(/\.json$/i, '')) || 'untitled') + '.json';

                // Use the FileSystem API if available
                if (isTopWindow && window.showSaveFilePicker) {
                    try {
                        const handle = await saveAs(suggested, this.data, slugify(this.prefix).slice(0, 32));
                        const record = await addRecentFile(this.prefix, handle);
                        if (record) {
                            insertFileOption(this, record);
                            this.filename         = '';
                            internals.$file.value = record;
                        }
                    }
                    catch (err) {
                        if (!err || err.name !== 'AbortError') throw err;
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
                    handled = true;
                    e.stopImmediatePropagation();
                    openRecentFile(this, internals, Number(this.value.slice(6)));
                    return;
                }

                // Selecting anything other than a recent file clears active disk handle
                internals.$file.value = null;

                // If not a prefixed option selected...
                if (!this.value.startsWith(this.prefix)) {
                    this.filename = '';
                    return;
                }

                // then parse it as .data
                const json = localStorage.getItem(this.value);
                const data = JSON.parse(json);
                this.filename = this.value.slice(this.prefix.length);
                this.data = data;
            }
        }));

        events('change', this).each((e) => {
            if (!handled) return;
            handled = false;
            e.stopImmediatePropagation();
        });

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
            if (recent && isTopWindow && window.showSaveFilePicker) getRecentFiles(prefix).then((files) => {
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
        // Return array of render signals
        return [
            Signal.tick(() => {
                // Disable $store/$delete without a localStorage item, and $save without a file handle
                const { options, filename } = this;
                const file = internals.$file.value;
                let n = -1, option;
                while (option = options[++n]) {
                    if (option.value === '$delete' || option.value === '$store') {
                        option.disabled = !filename;
                    }
                    else if (option.value === '$save') {
                        option.disabled = !file;
                    }
                }
            }),

            Signal.frame(() => {
                // Select default option and update state
                internals.$file.value = null;
                this.filename = this.value = '';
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
    filename: createStringAttribute('filename'),

    // Data is the parsed data object from storage
    data:     createObjectAttribute('data')
}, 'stephen.band/form-elements/storage-select/');
