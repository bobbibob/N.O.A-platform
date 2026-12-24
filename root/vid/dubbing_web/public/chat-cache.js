// IndexedDB cache of chat histories (one record per session): works when localStorage is full or unavailable,
// holds large chats, and lets a chat open instantly from the device before the network answers.
// Only the visible transcript is stored (the same data the page already shows); cleared when a session is deleted.
(() => {
  const DB = 'noa-chat-cache', STORE = 'history';
  let opening;
  const db = () => opening ||= new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('no indexedDB'));
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'session' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(request.error); };
  });
  const run = (mode, action) => db().then(base => new Promise((resolve, reject) => {
    const tx = base.transaction(STORE, mode), result = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result?.result); tx.onerror = tx.onabort = () => reject(tx.error);
  }));
  window.noaChatCache = {
    get: session => run('readonly', store => store.get(session)).catch(() => null),
    put: record => run('readwrite', store => store.put({ ...record, saved: Date.now() })).then(() => true).catch(() => false),
    remove: session => run('readwrite', store => store.delete(session)).catch(() => {}),
  };
})();
