export type OfflineFuelStatus = 'pending' | 'needs-review'

export type OfflineFuelEntry = {
  id: string
  userId: string
  createdAt: string
  payload: Record<string, unknown> & { clientRequestId: string }
  status: OfflineFuelStatus
  message?: string
  duplicateConfirmationRequired?: boolean
}

const DB_NAME = 'tanoor-fleet-offline'
const STORE_NAME = 'fuel-outbox'
const DB_VERSION = 1

function openQueueDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Offline storage is not available in this browser.'))
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' })
        store.createIndex('userId', 'userId', { unique: false })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('Could not open offline storage.'))
    request.onblocked = () => reject(new Error('Offline storage is busy in another tab. Close and reopen the app.'))
  })
}

async function runRequest<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openQueueDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode)
      const request = action(transaction.objectStore(STORE_NAME))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error || new Error('Offline storage request failed.'))
      transaction.onabort = () => reject(transaction.error || new Error('Offline storage transaction failed.'))
    })
  } finally {
    db.close()
  }
}

export async function listOfflineFuelEntries(userId: string): Promise<OfflineFuelEntry[]> {
  const entries = await runRequest<OfflineFuelEntry[]>('readonly', store => store.index('userId').getAll(userId))
  return entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export async function saveOfflineFuelEntry(entry: OfflineFuelEntry): Promise<void> {
  await runRequest<IDBValidKey>('readwrite', store => store.put(entry))
}

export async function removeOfflineFuelEntry(id: string): Promise<void> {
  await runRequest<undefined>('readwrite', store => store.delete(id))
}
