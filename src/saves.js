// IndexedDB stores the complete structured clone atomically, including the
// network version that was active when a world was created. Older browser
// saves remain readable and are never removed automatically.
let db
function open() {
  return (db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('twrail-worlds', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('worlds')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  }))
}
async function transaction(mode, action) {
  const storage = await open()
  return new Promise((resolve, reject) => {
    const tx = storage.transaction('worlds', mode)
    const req = action(tx.objectStore('worlds'))
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error)
  })
}
export async function savedNames() {
  const old = Object.keys(localStorage).filter((k) => k.startsWith('rail:'))
  const names = await transaction('readonly', (s) => s.getAllKeys()).catch(() => [])
  return [...new Set([...names, ...old])]
}
export async function saveWorld(w) {
  const key = 'rail:' + w.name
  await transaction('readwrite', (s) => s.put(w, key))
  return key
}
export async function readWorld(key) {
  const value = await transaction('readonly', (s) => s.get(key)).catch(() => null)
  return value || JSON.parse(localStorage.getItem(key))
}
