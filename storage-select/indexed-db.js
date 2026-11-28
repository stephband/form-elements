/**
indexed-db.js

IndexedDB persistence and File System Access helpers for `<select is="storage-select">`
recent file handles. FileSystemFileHandle objects are structured-cloneable (unlike
JSON), so IndexedDB is used to retain handles across page reloads.
**/

const DB_NAME    = 'storage-select';
const DB_VERSION = 1;
const STORE_NAME = 'files';

let dbPromise;

// Open (or reuse) the IndexedDB connection, resolving null if storage is unavailable
function openDatabase() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);

    dbPromise = new Promise((resolve) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        // Create object store and prefix index on initial setup
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
                store.createIndex('prefix', 'prefix', { unique: false });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror   = () => {
            // Clear cached promise so later attempts can retry
            dbPromise = null;
            resolve(null);
        };
    });

    return dbPromise;
}

// Wrap an IDBRequest in a Promise
function promisify(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror   = () => reject(request.error);
    });
}

// Wait for an IDBTransaction to finish committing
function finish(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror    = () => reject(transaction.error);
        transaction.onabort    = () => reject(transaction.error);
    });
}

/**
ensurePermission(handle, mode = 'read')
Checks and, if prompted, requests `'read'` or `'readwrite'` permission on a
`FileSystemFileHandle`. Must be called during a user gesture when prompting.
**/
export async function ensurePermission(handle, mode = 'read') {
    const opts = { mode };
    if (await handle.queryPermission(opts) === 'granted') return true;
    return await handle.requestPermission(opts) === 'granted';
}

/**
readFileHandle(handle)
Reads and parses JSON from `handle`, returning `undefined` if permission is denied.
Throws `NotFoundError` if the underlying file has been moved or deleted on disk.
**/
export async function readFileHandle(handle) {
    if (!(await ensurePermission(handle, 'read'))) return;
    const file = await handle.getFile();
    return JSON.parse(await file.text());
}

/**
writeFileHandle(handle, data)
Serialises `data` as formatted JSON and writes it to `handle`. Returns `true`
if written, or `false` if write permission was denied.
**/
export async function writeFileHandle(handle, data) {
    if (!(await ensurePermission(handle, 'readwrite'))) return false;
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify(data, null, 2));
    await writable.close();
    return true;
}

/**
getRecentFiles(prefix)
Returns saved file handle records for `prefix`, sorted most-recently saved first.
**/
export async function getRecentFiles(prefix) {
    const db = await openDatabase();
    if (!db) return [];

    // Fetch all records matching this storage-select prefix via index
    const tx    = db.transaction(STORE_NAME, 'readonly');
    const index = tx.objectStore(STORE_NAME).index('prefix');
    const items = await promisify(index.getAll(IDBKeyRange.only(prefix)));
    return items.sort((a, b) => b.updated - a.updated);
}

/**
getRecentFile(id)
Looks up a single saved file handle record by numeric `id`.
**/
export async function getRecentFile(id) {
    const db = await openDatabase();
    if (!db) return;

    const tx = db.transaction(STORE_NAME, 'readonly');
    return promisify(tx.objectStore(STORE_NAME).get(id));
}

/**
removeRecentFile(id)
Deletes a saved file handle record by numeric `id`.
**/
export async function removeRecentFile(id) {
    const db = await openDatabase();
    if (!db) return;

    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    await finish(tx);
}

/**
addRecentFile(prefix, handle, limit = 10)
Saves or updates a `FileSystemFileHandle` in the recent list for `prefix`,
deduplicating via `handle.isSameEntry()` and pruning oldest entries past `limit`.
**/
export async function addRecentFile(prefix, handle, limit = 10) {
    const db = await openDatabase();
    if (!db) return null;

    // Inspect existing entries outside the write transaction (isSameEntry is async)
    const existing = await getRecentFiles(prefix);
    let match = null;
    for (let i = 0; i < existing.length; i++) {
        try {
            if (await existing[i].handle.isSameEntry(handle)) {
                match = existing[i];
                break;
            }
        }
        catch (_) {}
    }

    const updated = Date.now();
    const tx      = db.transaction(STORE_NAME, 'readwrite');
    const store   = tx.objectStore(STORE_NAME);
    // Attach completion listener synchronously before awaiting so oncomplete is never missed
    const done    = finish(tx);

    // Update matched entry in place, or insert a new record and prune oldest overflow
    if (match) {
        const record = { id: match.id, prefix, name: handle.name, handle, updated };
        store.put(record);
        await done;
        return record;
    }

    const entry  = { prefix, name: handle.name, handle, updated };
    const addReq = store.add(entry);

    // Queue oldest overflow deletions synchronously in the same transaction
    for (let i = limit - 1; i < existing.length; i++) {
        store.delete(existing[i].id);
    }

    await done;
    return { id: addReq.result, ...entry };
}
