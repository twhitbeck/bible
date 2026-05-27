/**
 * IndexedDB cache for the measured layout (tops + heights). On a warm
 * load we skip the ~800 ms DOM-measure pass entirely and read back the
 * Float32Arrays in a few ms.
 *
 * Best-effort: any IDB failure (private mode, quota, missing API) returns
 * null and the caller falls back to fresh measurement.
 */

const DB_NAME = "bible-layout";
const DB_VERSION = 1;
const STORE = "layout";

export type CachedLayout = {
  tops: Float32Array;
  heights: Float32Array;
  totalHeight: number;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getCachedLayout(key: string): Promise<CachedLayout | null> {
  try {
    const db = await openDb();
    return await new Promise<CachedLayout | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const v = req.result;
        if (
          v &&
          typeof v === "object" &&
          v.tops instanceof Float32Array &&
          v.heights instanceof Float32Array &&
          typeof v.totalHeight === "number"
        ) {
          resolve(v as CachedLayout);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function setCachedLayout(key: string, value: CachedLayout): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* quota / private mode — ignore */
  }
}

/** Drop everything except the entry matching `keepKey`. */
export async function pruneOthers(keepKey: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        for (const k of req.result) if (k !== keepKey) store.delete(k);
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}
