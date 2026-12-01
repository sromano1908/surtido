"use strict";
// Datos guardados en el teléfono: las lecturas y la sesión protegida con PIN.
window.Local = (() => {
const ITER = 600000, MAX_TRIES = 5, SHIFT_MS = 12 * 60 * 60 * 1000, KEEP_MS = 24 * 60 * 60 * 1000, CLOCK_SLACK = 5 * 60 * 1000;
let dbp = null;

// ------------------------------------------------------------ IndexedDB
function open() {
  return dbp || (dbp = new Promise((ok, no) => {
    const q = indexedDB.open("control-surtido", 1);
    q.onupgradeneeded = () => {
      q.result.createObjectStore("lecturas", { keyPath: "id" });
      q.result.createObjectStore("kv");
    };
    q.onsuccess = () => { q.result.onversionchange = () => q.result.close(); ok(q.result); };
    q.onerror = () => { dbp = null; no(q.error); };
    q.onblocked = () => no(new Error("bloqueada"));
  }));
}
// Termina sólo cuando la transacción se completó. "strict" pide escribir en disco antes de confirmar.
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((ok, no) => {
    const t = db.transaction(store, mode, mode === "readwrite" ? { durability: "strict" } : undefined);
    let req;
    t.oncomplete = () => ok(req && req.result);
    t.onabort = t.onerror = () => no(t.error || new Error("No se guardó"));
    req = fn(t.objectStore(store));
  });
}
const kvGet = k => tx("kv", "readonly", s => s.get(k));
const kvSet = (k, v) => tx("kv", "readwrite", s => s.put(v, k));
const kvDel = k => tx("kv", "readwrite", s => s.delete(k));

// ------------------------------------------------------------ Lecturas
// local: "pendiente" hasta que el servidor responde con el mismo id. Una pendiente sólo se
// borra si su dueño la deshace antes del primer intento de envío.
const all = () => tx("lecturas", "readonly", s => s.getAll());
const put = r => tx("lecturas", "readwrite", s => s.put(r));
const del = id => tx("lecturas", "readwrite", s => s.delete(id));
async function prune() {
  const old = (await all()).filter(r => r.local !== "pendiente" && r.confirmada < Date.now() - KEEP_MS);
  for (const r of old) await del(r.id);
}

// ------------------------------------------------------------ Sesión cifrada
// Dos capas: una clave que sale del PIN y otra del navegador que no se puede exportar.
// La contraseña nunca se guarda. La clave del PIN sólo está en memoria mientras la app está abierta.
const mem = new Map();
let pinKey = null, salt = null, access = null, writing = Promise.resolve();
const enc = new TextEncoder(), dec = new TextDecoder();
const rnd = n => crypto.getRandomValues(new Uint8Array(n));

async function deviceKey(create) {
  let k = await kvGet("equipo");
  if (!k && create) {
    k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await kvSet("equipo", k);
  }
  return k;
}
async function derive(pin, s) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: s, iterations: ITER }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(key, bytes) {
  const iv = rnd(12), body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  const out = new Uint8Array(12 + body.length); out.set(iv); out.set(body, 12); return out;
}
const unseal = async (key, b) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12) }, key, b.slice(12)));

function save() {
  writing = writing.catch(() => {}).then(async () => {
    if (!pinKey || !access) return;
    const plain = enc.encode(JSON.stringify({ items: [...mem], access }));
    const body = await seal(await deviceKey(true), await seal(pinKey, plain));
    if (pinKey) await kvSet("boveda", { salt, body });
  });
  return writing;
}
// Supabase guarda aquí su sesión. Antes de crear el PIN, sólo está en memoria.
const storage = {
  getItem: async k => mem.has(k) ? mem.get(k) : null,
  setItem: async (k, v) => { mem.set(k, v); await save(); },
  removeItem: async k => { mem.delete(k); await save(); }
};

function weakPin(p) {
  if (!/^\d{6}$/.test(p)) return "El PIN debe tener 6 números.";
  const d = [...p].map(Number), step = n => d.every((x, i) => !i || x - d[i - 1] === n);
  return step(0) || step(1) || step(-1) || /^(\d\d)\1\1$/.test(p) || /^(\d{3})\1$/.test(p) ? "Ese PIN es fácil de adivinar. Usa otro." : "";
}
async function createPin(pin, profile) {
  salt = rnd(16); pinKey = await derive(pin, salt);
  access = { perfil: profile, expira: Date.now() + SHIFT_MS };
  await kvSet("intentos", 0); await kvSet("reloj", Date.now());
  await save();
}
async function setProfile(p) { if (access) { access.perfil = p; await save(); } }
const hasVault = async () => !!(await kvGet("boveda"));

// Borra el acceso guardado, pero nunca las lecturas.
async function wipe() {
  pinKey = null; access = null; mem.clear();
  await writing.catch(() => {});
  await kvDel("boveda"); await kvDel("equipo"); await kvDel("intentos");
}
// Si el reloj del teléfono retrocede, no se alarga el acceso sin internet.
async function expired() {
  if (!access) return true;
  const now = Date.now(), seen = (await kvGet("reloj")) || 0;
  if (now > seen) await kvSet("reloj", now);
  return now >= access.expira || now < seen - CLOCK_SLACK;
}
// Devuelve { perfil } o { error, borrado }.
async function unlock(pin) {
  const v = await kvGet("boveda"), dk = await deviceKey(false);
  if (!v || !dk) { await wipe(); return { error: "Entra otra vez con tu contraseña.", borrado: true }; }
  // El intento se cuenta antes de probar el PIN, para que cerrar la app no reinicie la cuenta.
  const n = ((await kvGet("intentos")) || 0) + 1;
  if (n > MAX_TRIES) { await wipe(); return { error: "Hubo demasiados intentos. Entra con tu contraseña.", borrado: true }; }
  await kvSet("intentos", n);
  try {
    const key = await derive(pin, v.salt);
    const data = JSON.parse(dec.decode(await unseal(key, await unseal(dk, v.body))));
    pinKey = key; salt = v.salt; access = data.access;
    mem.clear(); for (const [k, x] of data.items) mem.set(k, x);
  } catch {
    if (n >= MAX_TRIES) { await wipe(); return { error: "Hubo demasiados intentos. Entra con tu contraseña.", borrado: true }; }
    return { error: "El PIN no es correcto. Intentos restantes: " + (MAX_TRIES - n) + "." };
  }
  await kvSet("intentos", 0);
  if (await expired()) { await wipe(); return { error: "Tu acceso de 12 horas terminó o cambió la hora del teléfono. Entra con tu contraseña.", borrado: true }; }
  return { perfil: access.perfil };
}

return { open, all, put, del, prune, storage, weakPin, createPin, setProfile, hasVault, unlock, wipe, expired,
  expires: () => access && access.expira, hasAccess: () => !!access };
})();
