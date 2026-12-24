// The vector cache is separate from the heat database. Old tile records are no longer read or written.
let connection: Promise<IDBDatabase> | undefined;
function database() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("bilicraft-atlas", 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore("vectors");
      };
      open.onsuccess = () => {
        open.result.onversionchange = () => {
          open.result.close();
          connection = undefined;
        };
        resolve(open.result);
      };
      open.onerror = open.onblocked = () => reject(Error("无法打开浏览器地图缓存"));
    });
  }
  return connection;
}

type Table = "vectors";
export async function cached<T>(table: Table, key: IDBValidKey): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const req = db.transaction(table).objectStore(table).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function storeCache(table: Table, rows: [IDBValidKey, unknown][]) {
  if (!rows.length) return;
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(table, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(Error(tx.error?.name === "QuotaExceededError"
      ? "本地地图缓存空间不足" : "无法写入本地地图缓存"));
    const store = tx.objectStore(table);
    for (const [key, value] of rows) store.put(value, key);
  });
}
