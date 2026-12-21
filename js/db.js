// Armazenamento local em IndexedDB.
const STORES = ['accounts', 'categories', 'tx', 'meta'];
let conn;

function open() {
  conn ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('controle-financeiro', 1);
    r.onupgradeneeded = () => STORES.forEach((s) => r.result.createObjectStore(s, { keyPath: 'id' }));
    r.onsuccess = () => {
      r.result.onversionchange = () => { r.result.close(); conn = null; };
      r.result.onclose = () => { conn = null; };
      resolve(r.result);
    };
    r.onerror = () => { conn = null; reject(r.error); };
  });
  return conn;
}

/** Executa gravações em uma única transação: ou tudo entra, ou nada. */
async function write(stores, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, 'readwrite');
    t.oncomplete = () => resolve();
    t.onerror = t.onabort = () => reject(t.error ?? new Error('Gravação cancelada.'));
    fn((s) => t.objectStore(s));
  });
}

export async function loadAll() {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORES), out = {};
    STORES.forEach((s) => { t.objectStore(s).getAll().onsuccess = (e) => { out[s] = e.target.result; }; });
    t.oncomplete = () => resolve(out);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

export const put = (store, ...items) => write([store], (s) => items.forEach((i) => s(store).put(i)));
export const remove = (store, ...ids) => write([store], (s) => ids.forEach((id) => s(store).delete(id)));

/** Volta ao estado de instalação: apaga tudo e grava só as categorias padrão, na mesma transação. */
export const reset = (categories) => write(STORES, (s) => {
  STORES.forEach((k) => s(k).clear());
  categories.forEach((c) => s('categories').put(c));
  s('meta').put({ id: 'seed', value: 1 });
});

export const replaceAll = (data) => write(['accounts', 'categories', 'tx'], (s) => {
  for (const k of ['accounts', 'categories', 'tx']) {
    s(k).clear();
    data[k].forEach((i) => s(k).put(i));
  }
});
