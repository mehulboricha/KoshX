"use client";

const DB_NAME = "koshx_api_cache_v1";
const STORE_NAME = "entries";
const MAX_IDB_ENTRIES = 240;

export interface IdbCacheEntry {
  key: string; // u{userId}:{path}
  userId: number;
  path: string;
  data: unknown;
  etag?: string;
  savedAt: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
          store.createIndex("by_user", "userId", { unique: false });
          store.createIndex("by_saved", "savedAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function idbGet(userId: number, path: string): Promise<IdbCacheEntry | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(`u${userId}:${path}`);
      req.onsuccess = () => resolve((req.result as IdbCacheEntry | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbSet(userId: number, path: string, data: unknown, etag?: string): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const entry: IdbCacheEntry = {
        key: `u${userId}:${path}`,
        userId,
        path,
        data,
        etag,
        savedAt: Date.now(),
      };
      store.put(entry);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const total = countReq.result;
        if (total > MAX_IDB_ENTRIES) {
          const toDelete = total - MAX_IDB_ENTRIES;
          const idx = store.index("by_saved");
          let deleted = 0;
          idx.openCursor().onsuccess = (ev) => {
            const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
            if (cursor && deleted < toDelete) {
              cursor.delete();
              deleted += 1;
              cursor.continue();
            }
          };
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbDeleteByPrefix(userId: number | null, prefix?: string): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      if (userId === null && !prefix) {
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        return;
      }
      store.openCursor().onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor) return;
        const val = cursor.value as IdbCacheEntry;
        if (
          (userId === null || val.userId === userId) &&
          (!prefix || val.path.startsWith(prefix))
        ) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
