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

async function saveAs(filename, data, id) {
    // create a new handle
    const file = await window.showSaveFilePicker({ id, suggestedName: filename });
    // create a FileSystemWritableFileStream to write to
    const writable = await file.createWritable();
    // write to file
    await writable.write(JSON.stringify(data, null, 2));
    // close the file and write the contents to disk.
    await writable.close();
}

async function showDialog(select, internals, id) {
    // Set position anchor
    const anchorname =  '--storage-select-anchor-' + (++anchor);
    select.style['anchor-name'] = anchorname;

    // Wait for "name" input of dialog form
    const userInput = await requestDialog(id, select.getRootNode(), anchorname);
    if (!userInput || !userInput.name) {
        select.value = select.filename ?
            select.prefix + select.filename :
            '' ;

        return;
    }

    // Store
    const name = userInput.name;
    const key  = select.prefix + name;
    localStorage.setItem(key, JSON.stringify(select.data));

    // Create an option for key so that select.value may be set
    if (!select.querySelector('option[value="' + CSS.escape(key) + '"]')) {
        let marker = select.querySelector('[name="$localstorage"]')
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

    // Update state and close dialog
    select.value = key;
    select.filename = name;
}

export default element('<select is="storage-select">', {
    construct: function(shadow, internals) {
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

            '$save-as': async (e) => {
                // Mark as handled
                handled = true;
                e.stopImmediatePropagation();
                // Use the FileSystem API if available
                if (isTopWindow && window.showSaveFilePicker) {
                    await saveAs(this.filename + '.json', this.data, slugify(this.prefix));
                }
                // Fall back to an automatically clicked download link
                else {
                    downloadAs(this.filename + '.json', this.data);
                }

                // Restore menu to file name
                this.value = this.filename ?
                    this.prefix + this.filename :
                    '' ;
            },

            default: (e) => {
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

            const marker = this.querySelector('[name="$localstorage"]');
            if (marker) updateNodes(values, this, marker.nextElementSibling,
                // Create node from object
                (value) => create('option', { value: value, text: value.slice(prefix.length) }),
                // Match node to object
                (node, value) => node.value === value,
                // Detect whether node belongs to collection
                (node) => node.value && node.value.startsWith(prefix)
            );
        });
    },

    connect: function() {
        // Return array of render signals
        return [
            Signal.tick(() => {
                // Disable $store and $delete when a stored item is not selected
                const { options, filename } = this;
                let n = -1, option;
                while (option = options[++n]) if (option.value === '$delete' || option.value === '$store') {
                    option.disabled = !filename;
                }
            }),

            Signal.frame(() => {
                // Select default option and update state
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
