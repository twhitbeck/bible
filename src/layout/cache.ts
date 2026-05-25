/**
 * IndexedDB cache for prepared pretext output. Persists the per-item
 * widths/break-data across sessions so a warm load skips the `prepare`
 * pass. Single object store; one record per (font, content) pair.
 *
 * All operations are best-effort — IDB can fail in private mode, on
 * quota errors, or in obscure environments. Every helper returns either
 * a value or null/void; callers fall back to the un-cached path.
 */

const DB_NAME = "bible-prepared";
const DB_VERSION = 1;
const STORE = "prepared";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getCached(key: string): Promise<unknown[] | null> {
  try {
    const db = await openDb();
    return await new Promise<unknown[] | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const v = req.result;
        resolve(Array.isArray(v) ? v : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function setCached(key: string, value: unknown[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* quota / private mode / etc. — ignore */
  }
}

/**
 * Drop everything except the entry matching `keepKey`. Called after a
 * successful write to keep the DB from accumulating stale entries when
 * fonts or content change between sessions.
 */
export async function pruneOthers(keepKey: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        for (const k of req.result) {
          if (k !== keepKey) store.delete(k);
        }
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}
