"use strict";
(() => {
const $ = id => document.getElementById(id);
const APP_VERSION = window.SURTIDO_VERSION;
document.querySelectorAll("[data-version]").forEach(x => { x.textContent = "v" + APP_VERSION.numero; });
const TZ = "America/Mexico_City";
const FLOOR = ["almacen", "inventarios", "surtido", "recepcion", "tarima"];
const ROLES = [["almacen", "Almacén"], ["inventarios", "Empacado"], ["supervisor", "Supervisor"], ["admin", "Administrador"],
  ["surtido", "Surtido (después)"], ["recepcion", "Empaque terminado (después)"], ["tarima", "Tarima (después)"]];
const PICK = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*-[0-9]+$/; // La misma regla que usa el servidor.
const FINAL = ["aplicada", "duplicada", "espera", "rechazada", "descartada"];
const TAGS = { aplicada: ["Subida", "ok"], duplicada: ["Ya estaba", "wait"], espera: ["No entregado", "bad"],
  rechazada: ["Rechazada", "bad"], descartada: ["Descartada", "bad"], deshecha: ["Deshecha", "wait"] };
const isHeld = m => m?.startsWith("Solicitud de cancelación pendiente.");
const isWaiting = m => isHeld(m) || / no lo ha entregado/.test(m || "");
const ALERT_MIN = 15; // Se usa mientras no haya una meta guardada.
const { finalOf, isDone, stateOf, pace, waited } = Reportes;
const OLD_MS = 5 * 60 * 1000, BACKUP_MS = 24 * 60 * 60 * 1000;
const BOARD_MS = 10000, RETRY_MS = 15000, PROFILE_MS = 10 * 60 * 1000;

const store = (kind, k, v) => { try { const s = window[kind]; return v === undefined ? s.getItem(k) : v === null ? s.removeItem(k) : s.setItem(k, v); } catch { return null; } };
// Operación al iniciar un turno. Una práctica elegida en Ajustes sólo se conserva en esta
// ventana al recargar o desbloquear; no se hereda del modo guardado por versiones anteriores.
let phase = "cargando", sb = null, me = null, draft = null, practice = store("sessionStorage", "modoTurno") === "practica";
let recs = new Map(), seq = 0, shown = "", net = "ok"; // net: ok, offline, login, permiso o error
let saving = Promise.resolve(), work = Promise.resolve(), syncing = false, again = false;
let day = "", today = "", board = null, boardReq = 0, filter = "", fixing = null, resetArmed = 0, outArmed = 0;
let repDay = "", report = null, repReq = 0;
let listContext = null, listSaving = false;
let manualContext = null, manualSaving = false;
let cancelContext = null, cancelSaving = false;
let audio = null, camera = null, touched = Date.now(), checked = 0, swReg = null, updating = false, closing = false;

const fmt = (t, full) => new Date(t).toLocaleString("es-MX", { timeZone: TZ, hour: "2-digit", minute: "2-digit", ...(full ? { day: "2-digit", month: "2-digit" } : {}) });
const canon = v => String(v || "").normalize("NFKC").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const isPick = v => { const c = canon(v); return c.length <= 80 && PICK.test(c); };
function el(tag, text, cls) { const x = document.createElement(tag); if (text !== undefined) x.textContent = text; if (cls) x.className = cls; return x; }
function notice(t) { $("notice").textContent = t || ""; $("notice").hidden = !t; }
function limit(p, ms = 12000) {
  let t;
  return Promise.race([Promise.resolve(p), new Promise((_, no) => { t = setTimeout(() => no({ code: "timeout" }), ms); })]).finally(() => clearTimeout(t));
}
// Enviar y deshacer nunca ocurren a la vez.
function exclusive(fn) { const p = work.then(fn); work = p.catch(() => {}); return p; }
async function rpc(name, args) {
  const { data, error } = await limit(sb.rpc(name, args));
  if (error) throw error;
  return data;
}
const isAuthError = e => /^PGRST30/.test((e && e.code) || "");
function why(e) {
  const c = e && e.code;
  if (c === "P0001") return e.message;
  if (c === "42501") return "Tu cuenta no tiene permiso para hacer esto. Avisa al administrador.";
  if (isAuthError(e)) return "Tu sesión terminó. Vuelve a entrar.";
  return "No hay respuesta del servidor. Revisa la conexión y vuelve a intentarlo.";
}
// "ok" sólo si hay una sesión de esta misma persona. Sin sesión, Supabase enviaría la
// solicitud como anónima y el error parecería falta de permiso.
async function session() {
  try {
    const { data, error } = await limit(sb.auth.getSession());
    if (data && data.session) return me && data.session.user.id !== me.id ? "login" : "ok";
    return error && error.name === "AuthRetryableFetchError" ? "offline" : "login";
  } catch { return "offline"; }
}
async function reachable() {
  try { return (await limit(fetch("sw.js", { method: "HEAD", cache: "no-store" }), 5000)).ok; } catch { return false; }
}

// ------------------------------------------------------------ Acceso
function configError(c) {
  if (!c || !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(c.url) || !c.publishableKey) return "Falta conectar Supabase. Completa el archivo config.js.";
  let role = "";
  try { role = JSON.parse(atob(c.publishableKey.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role; } catch { /* Las claves nuevas no son JWT. */ }
  if (c.publishableKey.startsWith("sb_secret_") || role === "service_role")
    return "config.js tiene una clave secreta. Quítala, cámbiala en Supabase y usa la clave publicable.";
  return "";
}
function makeClient() {
  const c = window.CONTROL_CONFIG;
  sb = window.supabase.createClient(c.url, c.publishableKey, {
    auth: { storage: Local.storage, storageKey: "sesion", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
}
const isFloor = () => !!me && FLOOR.includes(me.rol);
function allowed() {
  if (phase !== "app" || !me) return [];
  if (isFloor()) return me.etapa ? ["escanear", "reportes", "ayuda"] : ["reportes", "ayuda"];
  return me.rol === "admin" ? ["tablero", "reportes", "usuarios", "ayuda"] : me.rol === "supervisor" ? ["tablero", "reportes", "ayuda"] : [];
}
// Recargar borra de la memoria la sesión y la clave del PIN. Lo guardado en el teléfono sigue ahí.
async function restart(msg) {
  if (closing) return;
  closing = true; stopCam();
  await saving.catch(() => {});
  if (msg) store("sessionStorage", "aviso", msg);
  location.reload();
}
async function endAccess(msg) {
  if (closing) return;
  await saving.catch(() => {});
  await Local.wipe();
  store("sessionStorage", "modoTurno", null);
  await restart(msg);
}
async function showLogin(msg) {
  phase = "entrar"; $("loginMsg").textContent = msg || "";
  try {
    const n = {};
    for (const r of await Local.all()) if (r.local === "pendiente") n[r.clave] = (n[r.clave] || 0) + 1;
    const t = Object.entries(n).map(([k, v]) => k + ": " + v).join(", ");
    $("kept").textContent = "Lecturas guardadas sin subir: " + t + ". Cada persona debe entrar con su cuenta para subir las suyas.";
    $("kept").hidden = !t;
  } catch { /* El inicio ya avisó si no se puede guardar en el teléfono. */ }
  route();
}
function showStage() {
  if (!me.etapa) return;
  $("stageName").textContent = me.etapa.nombre; $("stageHelp").textContent = me.etapa.ayuda;
}
async function enter(profile, fresh) {
  if (fresh) { practice = false; store("sessionStorage", "modoTurno", null); }
  waitingBefore = Infinity;
  me = profile; touched = Date.now(); checked = fresh ? Date.now() : 0;
  await Local.prune();
  const mine = (await Local.all()).filter(r => r.uid === me.id);
  recs = new Map(mine.map(r => [r.id, r]));
  seq = mine.reduce((m, r) => Math.max(m, r.seq), 0);
  phase = "app"; showStage();
  if (isFloor() && !me.etapa) notice("Tu etapa todavía no está habilitada.");
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then(renderAccount, () => {});
  route(); renderScan(); sync();
  if (!fresh) refreshProfile();
}
// Al volver la señal, revisa si la cuenta sigue activa y si cambió su rol.
async function refreshProfile() {
  const uid = me && me.id; if (!uid) return;
  const s = await session();
  if (s !== "ok") { if (s === "login") { net = "login"; renderScan(); } return; }
  try {
    const p = await rpc("mi_perfil");
    if (!me || me.id !== uid) return;
    if (!p) { await endAccess("Tu cuenta está desactivada. Las lecturas pendientes siguen en este teléfono. Avisa al administrador."); return; }
    if (p.id !== uid) return;
    const changed = JSON.stringify(p) !== JSON.stringify(me);
    checked = Date.now(); me = p; await Local.setProfile(p);
    if (changed) { stopCam(); showStage(); notice(isFloor() && !me.etapa ? "Tu etapa todavía no está habilitada." : ""); route(); }
  } catch { /* Se revisará otra vez cuando haya conexión. */ }
}

// ------------------------------------------------------------ Vistas
const view = () => { const ok = allowed(), h = location.hash.slice(1); return ok.includes(h) ? h : ok[0] || ""; };
function route() {
  const ok = allowed(), v = phase === "app" ? view() : phase;
  for (const x of ["entrar", "crear", "pin", "escanear", "tablero", "reportes", "usuarios", "ayuda"]) $("v-" + x).hidden = x !== v;
  $("nav").hidden = ok.length < 2; $("accountBtn").hidden = phase !== "app";
  $("accountBtn").textContent = me ? "Ajustes · " + me.clave : "Ajustes";
  $("modeBand").hidden = !["escanear", "tablero", "reportes"].includes(v);
  document.querySelectorAll("#nav a").forEach(a => {
    const k = a.hash.slice(1); a.hidden = !ok.includes(k);
    if (k === v) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  if (v !== "escanear") stopCam();
  renderMode(); renderChip();
  if (v === "tablero") { renderBoard(); loadBoard(); }
  if (v === "reportes") { renderReport(); loadReport(); loadReports(); loadBackupInfo(); }
  if (v === "usuarios") loadUsers();
  if (v === "escanear") focusScan();
  if (v === "pin") $("pin").focus();
}
function renderMode() {
  $("modeBand").classList.toggle("practice", practice);
  $("modeText").textContent = practice ? "MODO DE PRUEBA" : "OPERACIÓN";
  $("modeHelp").textContent = practice ? "Los escaneos NO cuentan en Operación." : "Los escaneos cuentan en la operación real.";
  $("scanMode").hidden = !practice;
  $("modeSettingsText").textContent = practice ? "Estás en Práctica. Para trabajar con pedidos reales, cambia a Operación." : "Estás en Operación. Activa Práctica sólo para hacer pruebas.";
  $("modePractice").setAttribute("aria-pressed", practice); $("modeLive").setAttribute("aria-pressed", !practice);
  $("modePractice").textContent = practice ? "Práctica activa" : "Activar Práctica";
  $("modeLive").textContent = practice ? "Usar Operación" : "Operación activa";
  $("dayWrap").hidden = $("repDayWrap").hidden = practice; $("resetWrap").hidden = !practice;
  $("boardTitle").textContent = practice ? "Avance de práctica" : "Avance del día";
}
function setMode(p) {
  if (p === practice) return;
  practice = p; store("sessionStorage", "modoTurno", p ? "practica" : "operacion");
  board = null; boardReq++; filter = ""; day = ""; repDay = ""; report = null; repReq++; $("repMsg").textContent = ""; $("repList").replaceChildren(); shown = ""; $("resetMsg").textContent = ""; notice("");
  $("scanCancelMsg").hidden = $("scanCancelRows").hidden = true; $("scanCancelRows").replaceChildren();
  result("", "Listo para escanear", p ? "Estás en Práctica." : "Estás en Operación, con pedidos reales.");
  route(); renderScan();
}

// ------------------------------------------------------------ Escaneo
function feedback(kind) {
  try { navigator.vibrate && navigator.vibrate(kind === "err" ? [180, 80, 180] : kind === "dup" ? [80, 60, 80] : 60); } catch { /* Opcional. */ }
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume();
    const o = audio.createOscillator(), g = audio.createGain(), n = audio.currentTime;
    o.frequency.value = kind === "err" ? 200 : kind === "dup" ? 560 : 1100; g.gain.value = .15;
    o.connect(g).connect(audio.destination); o.start(n); o.stop(n + (kind === "err" ? .5 : .14));
  } catch { /* Sin sonido, el color y el texto muestran el resultado. */ }
}
function result(kind, title, msg, quiet) {
  $("result").className = "result " + (kind === "saved" ? "dup" : kind);
  $("result").querySelector("strong").textContent = title; $("result").querySelector("span").textContent = msg;
  if (kind && !quiet) feedback(kind);
}
const mine = () => [...recs.values()].sort((a, b) => b.seq - a.seq);
const pending = () => mine().filter(r => r.local === "pendiente").reverse();
const undoable = () => {
  const r = mine().find(x => x.practica === practice && x.estado !== "deshecha");
  return r && (r.local === "pendiente" || r.estado === "aplicada" || r.estado === "espera") ? r : null;
};
function focusScan() { if (phase === "app" && view() === "escanear" && !camera && !document.querySelector("dialog[open]")) $("scanInput").focus({ preventScroll: true }); }

// Guarda de una en una. Sólo muestra "Guardado" cuando la lectura ya quedó en el teléfono.
function capture(raw) {
  if (!me || !me.etapa || closing) return;
  const job = { raw: String(raw).trim(), me, practice };
  touched = Date.now();
  saving = saving.then(() => saveScan(job)).catch(() => {
    shown = ""; result("err", "No se guardó", "Este teléfono no pudo guardar la lectura. No sigas escaneando. Revisa el espacio libre y avisa al supervisor.");
  });
}
async function saveScan(j) {
  const code = canon(j.raw);
  if (!code) return;
  if (await Local.expired()) { setTimeout(() => endAccess("Tu acceso de 12 horas terminó o cambió la hora del teléfono. La última lectura no se guardó. Entra y escanéala otra vez."), 0); return; }
  if (!isPick(code)) { shown = ""; result("err", j.raw.slice(0, 60), "Ese código no parece un pick. No se guardó."); return; }
  const dup = pending().find(r => r.codigo === code && r.etapa === j.me.etapa.id && r.practica === j.practice);
  if (dup) { shown = dup.id; result("dup", code, "Ya la escaneaste y falta subirla. No se contó otra vez."); return; }
  // Ya está en el servidor, en espera de la entrega. No crea otra; sólo revisa si ya se entregó.
  const wait = mine().find(r => r.estado === "espera" && r.codigo === code && r.etapa === j.me.etapa.id && r.practica === j.practice);
  if (wait) {
    shown = wait.id; result("err", code, "Última revisión: " + wait.mensaje + ". Ya lo escaneaste y no se contó otra vez.");
    checkWaiting(wait.id); return;
  }
  const r = { id: crypto.randomUUID(), uid: j.me.id, clave: j.me.clave, codigo: code, etapa: j.me.etapa.id, practica: j.practice,
    leida: new Date().toISOString(), seq: ++seq, local: "pendiente", enviada: false, estado: "", mensaje: "", confirmada: 0 };
  await Local.put(r);
  recs.set(r.id, r); shown = r.id;
  result("saved", code, "Guardado en el teléfono. Falta subir.");
  renderScan(); sync();
}

// ------------------------------------------------------------ Subida
async function sync() {
  if (phase !== "app" || !isFloor() || closing) return;
  if (syncing) { again = true; return; }
  syncing = true; renderChip();
  try { do { again = false; } while (await pass() && again); }
  catch { net = "error"; }
  finally { syncing = false; renderScan(); }
}
// Devuelve false si no tiene caso seguir por ahora, por ejemplo, si no hay señal.
async function pass() {
  const list = pending(), uid = me.id;
  if (!list.length) { if (net !== "login") net = "ok"; return true; }
  const s = await session();
  if (s !== "ok") { net = s; return false; }
  let bad = false;
  for (const { id } of list) {
    if (!me || me.id !== uid || closing) return false;
    const x = await exclusive(() => sendOne(id));
    if (x === "error") bad = true; // Si falla una lectura, las demás siguen subiendo.
    else if (x !== "ok") { net = x; return false; }
    renderScan();
  }
  net = bad ? "error" : "ok";
  return true;
}
async function sendOne(id) {
  let r = recs.get(id);
  if (!r || r.local !== "pendiente") return "ok";
  if (!r.enviada) { // Desde aquí quizá ya llegó al servidor, así que no se puede borrar del teléfono.
    r = { ...r, enviada: true }; await Local.put(r); recs.set(id, r);
  }
  let x;
  try {
    x = await rpc("subir_lectura", { p_id: r.id, p_codigo: r.codigo, p_etapa: r.etapa, p_practica: r.practica,
      p_leida_en: r.leida, p_reloj: new Date().toISOString() });
  } catch (e) {
    const c = (e && e.code) || "";
    if (c === "P0001" || /^2[23]/.test(c)) {
      const m = c === "P0001" ? e.message : "El servidor no aceptó los datos. Muestra el teléfono al supervisor.";
      if (r.mensaje !== m) { r = { ...r, mensaje: m }; await Local.put(r); recs.set(id, r); }
      if (shown === id) result("err", r.codigo, m + ". Sigue guardada en el teléfono.");
      return "error";
    }
    return c === "42501" ? "permiso" : isAuthError(e) ? "login" : "offline";
  }
  // Sin una respuesta válida para este mismo id, la lectura sigue pendiente.
  if (!x || x.id !== r.id || !FINAL.includes(x.estado)) return "error";
  r = { ...r, local: "subida", estado: x.estado, mensaje: x.mensaje, confirmada: Date.now() };
  await Local.put(r); recs.set(id, r);
  if (x.dudosa) notice("La hora de una lectura quedó marcada para revisión. Activa la hora automática del teléfono.");
  const missing = isWaiting(x.mensaje) && (x.estado === "espera" || x.estado === "duplicada");
  if (missing && shown !== id) { feedback("err"); notice(r.codigo + ": " + x.mensaje + "."); }
  if (x.estado === "rechazada" && shown !== id) { feedback("err"); notice(r.codigo + ": " + x.mensaje + ". Avisa al supervisor."); }
  if (shown === id) {
    const kind = x.estado === "aplicada" ? "ok" : missing || x.estado === "rechazada" || x.estado === "descartada" ? "err" : "dup";
    result(kind, r.codigo, x.mensaje + "." + (x.estado === "espera" && !isHeld(x.mensaje) ? " Pide que lo escaneen. No tienes que volver a escanearlo." : ""), kind === "ok");
  }
  return "ok";
}
// Vuelve a enviar el mismo id. Como el servidor ya lo conoce, no crea otra lectura: sólo
// devuelve el estado actual. Así el teléfono se entera cuando la etapa anterior lo entrega.
let checking = false, waitingBefore = Infinity;
async function checkWaiting(only) {
  if (checking || phase !== "app" || !isFloor() || closing) return;
  const uid = me.id, waiting = mine().filter(r => r.estado === "espera");
  // Continúa desde la última lectura revisada y vuelve al principio al llegar al final.
  // El límite protege la conexión sin dejar fuera a las lecturas más antiguas.
  const list = only ? waiting.filter(r => r.id === only) : waiting.filter(r => r.seq < waitingBefore)
    .concat(waiting.filter(r => r.seq >= waitingBefore)).slice(0, 30);
  if (!list.length) return;
  checking = true;
  try {
    if (await session() !== "ok") return;
    for (const { id } of list) {
      if (!me || me.id !== uid || closing) return;
      await exclusive(async () => {
        let r = recs.get(id);
        if (!r || r.estado !== "espera") return;
        // Avanza incluso si falla esta consulta: una lectura con error no debe bloquear las demás.
        if (!only) waitingBefore = r.seq;
        const x = await rpc("subir_lectura", { p_id: r.id, p_codigo: r.codigo, p_etapa: r.etapa, p_practica: r.practica,
          p_leida_en: r.leida, p_reloj: new Date().toISOString() });
        if (!x || x.id !== r.id || !FINAL.includes(x.estado) || (x.estado === r.estado && x.mensaje === r.mensaje)) return;
        const changed = x.estado !== r.estado;
        r = { ...r, estado: x.estado, mensaje: x.mensaje, confirmada: Date.now() };
        await Local.put(r); recs.set(id, r);
        if (!changed && !isHeld(x.mensaje)) return;
        const kind = x.estado === "aplicada" ? "ok" : x.estado === "duplicada" ? "dup" : "err";
        feedback(kind);
        if (shown === id) result(kind, r.codigo, x.mensaje + ".", true); else notice(r.codigo + ": " + x.mensaje + ".");
      });
    }
  } catch { /* Se revisará otra vez cuando haya conexión. */ }
  finally { checking = false; renderScan(); }
}
async function undo() {
  const target = undoable(); if (!target) return;
  await saving;
  await exclusive(async () => {
    const r = recs.get(target.id); if (!r) return;
    shown = "";
    try {
      if (r.local === "pendiente") {
        if (r.enviada) { result("dup", r.codigo, "Puede que ya haya llegado al servidor. Espera a que termine de subir y vuelve a intentarlo."); return; }
        await Local.del(r.id); recs.delete(r.id);
      } else {
        await rpc("deshacer_lectura", { p_id: r.id });
        const u = { ...r, estado: "deshecha", mensaje: "Lectura deshecha" };
        recs.set(r.id, u); await Local.put(u);
      }
      result("dup", r.codigo, "Se deshizo la última lectura.");
    } catch (e) { result("err", r.codigo, "No se confirmó que se deshizo. " + why(e)); }
  });
  renderScan();
}
const NET = {
  ok: "", offline: "No hay respuesta del servidor. Puedes seguir escaneando; la app volverá a intentar subirlas.",
  login: "Vuelve a entrar para subirlas. Mientras tanto, puedes seguir escaneando.",
  permiso: "Tu cuenta no tiene permiso para subir lecturas. No borres la app y avisa al administrador.",
  error: "Algunas lecturas no se pudieron subir. Siguen guardadas. No borres la app y avisa al supervisor."
};
function renderChip() {
  const n = pending().length, c = $("syncChip");
  c.hidden = phase !== "app" || !isFloor();
  c.className = "chip" + (net === "login" || net === "permiso" || net === "error" ? " bad" : n ? " wait" : "");
  c.textContent = n ? (syncing ? "Subiendo: " + n : n + " por subir") : net === "login" ? "Vuelve a entrar" : "Todo subido";
  const old = n ? Date.parse(pending()[0].leida) : 0;
  $("pendingWarn").hidden = !n || Date.now() - old < OLD_MS;
  $("pendingWarn").textContent = n ? (n === 1 ? "Hay 1 lectura" : "Hay " + n + " lecturas") + " sin subir. La primera es de las " + fmt(old) + " Conecta este teléfono a internet y deja la app abierta. No borres la app ni los datos de Chrome." : "";
  renderAccount();
}
function renderScan() {
  renderChip();
  $("undoBtn").disabled = !undoable();
  // Si un pick se repitió, muestra sólo la lectura principal.
  const here = mine().filter(r => r.practica === practice), main = new Set(here.filter(r => r.estado !== "duplicada").map(r => r.codigo)), seen = new Set();
  const list = here.filter(r => {
    if (r.estado !== "duplicada") return true;
    if (main.has(r.codigo) || seen.has(r.codigo)) return false;
    seen.add(r.codigo); return true;
  }).slice(0, 10);
  $("recent").replaceChildren(...list.map(r => {
    const li = el("li"), [t, cls] = r.local === "pendiente" ? (r.mensaje ? ["No se pudo subir", "bad"] : ["Falta subir", "wait"])
      : r.mensaje?.startsWith("Pick cancelado.") ? ["Cancelado", "bad"]
        : isHeld(r.mensaje) ? ["Solicitud pendiente", "bad"] : TAGS[r.estado] || ["Subida", "ok"];
    li.append(el("strong", r.codigo), el("span", fmt(r.leida) + " · " + t, "tag " + cls)); return li;
  }));
  $("emptyRecent").hidden = list.length > 0;
}
async function renderAccount() {
  if (phase !== "app" || !me || !$("accountDialog").open) return;
  const n = pending().length;
  $("who").textContent = me.clave;
  $("supportVersion").textContent = "Versión " + APP_VERSION.numero + " · " + APP_VERSION.fecha
    + ". Indica esta versión al pedir soporte.";
  $("expiry").textContent = "Tu acceso termina: " + fmt(Local.expires(), true);
  $("syncText").hidden = $("syncBtn").hidden = !isFloor();
  $("syncText").textContent = n ? n + " lecturas por subir. " + NET[net] : net === "login" ? "No hay lecturas por subir. Tu sesión terminó; vuelve a entrar." : "Todo está subido.";
  $("syncBtn").disabled = syncing || !n;
  $("reloginBtn").hidden = net !== "login";
  let safe = false;
  try { safe = await navigator.storage.persisted(); } catch { /* No disponible. */ }
  const off = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  $("storageText").textContent = (off ? "Ya puede abrirse sin señal. " : "Todavía no puede abrirse sin señal. Déjala abierta con internet un momento. ")
    + (safe ? "Chrome protege sus datos si falta espacio." : "Chrome podría borrar sus datos si falta espacio. Instala la app y sube las lecturas pronto.");
}

// ------------------------------------------------------------ Cámara
const floorCamera = {
  panel: $("cam"), video: $("video"), open: $("camBtn"), close: $("camStop"),
  lamp: $("torchBtn"), message: $("camMsg"), input: $("scanInput")
};
const cancelCamera = {
  panel: $("cancelCam"), video: $("cancelVideo"), open: $("cancelCamBtn"), close: $("cancelCamStop"),
  lamp: $("cancelTorchBtn"), message: $("cancelCamMsg"), input: $("cancelFolio")
};
function stopCam() {
  if (!camera) return;
  const { ui } = camera; camera = null;
  Camara.stop(ui.video);
  ui.panel.hidden = true; ui.open.hidden = false; ui.lamp.hidden = true;
  ui.lamp.setAttribute("aria-pressed", "false");
  if (ui === cancelCamera) previewCancellation();
}
function bindCamera(ui, accepts, read, multiple) {
  ui.open.onclick = async () => {
    stopCam();
    const active = { ui, torch: null };
    camera = active; ui.message.hidden = true; ui.panel.hidden = false; ui.open.hidden = true; ui.input.blur();
    try {
      let warned = 0;
      const result = await Camara.start(ui.video, accepts, code => {
        if (camera !== active) return;
        if (code) { read(code); return; }
        if (Date.now() - warned > 3000) { warned = Date.now(); multiple(); }
      });
      if (camera === active && result?.torch) { active.torch = result.torch; ui.lamp.hidden = false; }
    } catch (error) {
      if (camera !== active) return;
      stopCam(); ui.message.hidden = false;
      ui.message.textContent = error?.name === "NotAllowedError" ? "Permite el uso de la cámara en los ajustes de Chrome. También puedes usar la Zebra o el teclado."
        : error?.message === "sin-soporte" ? "Este navegador no puede leer códigos con la cámara. Usa Chrome en Android, la Zebra o el teclado."
        : "No se pudo abrir la cámara. Cierra otras apps que la estén usando o usa la Zebra.";
    }
  };
  ui.close.onclick = () => { stopCam(); ui.input.focus({ preventScroll: true }); };
  ui.lamp.onclick = async () => {
    const active = camera;
    if (active?.ui !== ui || !active.torch) return;
    const on = ui.lamp.getAttribute("aria-pressed") !== "true";
    try {
      await active.torch(on);
      if (camera === active) ui.lamp.setAttribute("aria-pressed", on);
    } catch { if (camera === active) ui.lamp.hidden = true; }
  };
}

// ------------------------------------------------------------ Tablero
async function loadBoard() {
  if (view() !== "tablero" || closing) return;
  const req = ++boardReq;
  try {
    const s = await session();
    if (req !== boardReq) return;
    if (s === "login") { net = "login"; notice("Tu sesión terminó. Toca tu clave y vuelve a entrar."); return; }
    if (s === "offline") throw { code: "offline" };
    const b = await rpc("tablero", { p_dia: day || null, p_practica: practice });
    if (req !== boardReq) return;
    board = { ...b, picks: Listas.merge(b) }; today = b.hoy; notice("");
    $("updated").textContent = "Actualizado: " + fmt(b.ahora);
    renderBoard();
  } catch (e) {
    if (req !== boardReq) return;
    if (!board) $("progressText").textContent = "Se necesita internet para ver el tablero.";
    notice(e && (e.code === "42501" || isAuthError(e)) ? why(e) : board ? "No se pudo actualizar el tablero. Lo que ves puede estar atrasado." : "Se necesita internet para ver el tablero.");
  }
}
const groupOf = p => p.atrasado && !isDone(p) ? "atrasado" : stateOf(p);
function model() {
  const used = new Set(board.picks.flatMap(p => p.etapas));
  const steps = board.etapas.filter(e => e.activa || used.has(e.id));
  const names = Object.fromEntries(steps.map(e => [e.id, e.estado]));
  if (board.picks.some(p => p.atrasado && !isDone(p))) names.atrasado = "Pendientes de otros días";
  return { steps, names };
}
const GOAL = { completo: "Meta cumplida", vencida: "Ya pasó la hora de colecta", midiendo: "Midiendo el ritmo", "a-tiempo": "Van a tiempo", atrasado: "Van atrasados" };
function renderGoal(current, live, now) {
  const m = board.meta, box = $("goalBox"); box.className = "goal";
  $("goalBtn").hidden = !live; $("goalBtn").textContent = m ? "Cambiar meta" : "Poner meta";
  if (!m) {
    $("goalTitle").textContent = live ? "Falta la meta del día" : "Ese día no tuvo meta";
    $("goalText").textContent = live ? "Escribe el total de picks y la hora de colecta para saber si van a tiempo." : "";
    return;
  }
  const p = pace(current, m, now), parts = [p.cerrados + " de " + p.total + " cerrados. Faltan " + p.faltan + "."];
  if (live) box.classList.add(p.estado);
  $("goalTitle").textContent = (live ? GOAL[p.estado] + " · " : "") + "Colecta: " + m.limite;
  if (live && p.ritmo !== null) parts.push("Llevan " + p.ritmo + " por hora.");
  if (live && p.necesario !== null) parts.push("Necesitan " + p.necesario + " por hora.");
  if (live && p.estado === "midiendo") parts.push("El ritmo aparecerá 10 minutos después del primer cierre.");
  if (p.sinEscanear) parts.push(p.sinEscanear + " todavía no se han escaneado.");
  if (p.deMas) parts.push("Hay " + p.deMas + " más que el total. Revisa la meta.");
  $("goalText").textContent = parts.join(" ");
}
function renderBoard() {
  $("dayInput").value = day || today; $("exportBtn").disabled = !board || (!board.picks.length && !board.lista?.folios.length && !board.cancelaciones?.length);
  if (!board) {
    $("closedDayText").textContent = "Cargando cierres…";
    $("closedDayBtn").disabled = $("pasteListBtn").disabled = true;
    $("planSummary").textContent = "Cargando lista…"; $("planAudit").textContent = "";
    $("missingListBtn").hidden = true;
    $("manualAlmacenBtn").hidden = true;
    $("cancelBox").hidden = true; $("cancelRows").replaceChildren();
    $("progressText").textContent = "Cargando…"; $("progress").value = 0;
    for (const id of ["flow", "cols", "rows", "fixes", "review"]) $(id).replaceChildren();
    $("reviewBox").hidden = $("goalBox").hidden = $("lateBtn").hidden = true;
    $("emptyRows").hidden = $("emptyFixes").hidden = true;
    return;
  }
  const { steps, names } = model(), picks = board.picks, current = picks.filter(p => practice || p.dia === (day || today)), now = Date.parse(board.ahora);
  const live = practice || !day || day === today;
  const selectedDay = day || today, closedOnDay = p => Reportes.closedOn(p, selectedDay, practice);
  const hasClosures = practice || Array.isArray(board.cierres_dia);
  $("closedDayBtn").disabled = !hasClosures;
  if (!hasClosures && filter === "cerrados_dia") filter = "";
  $("closedDayBtn").setAttribute("aria-pressed", filter === "cerrados_dia");
  $("closedDayText").textContent = hasClosures
    ? (practice ? "Cerrados en Práctica: " : selectedDay === today ? "Cerrados hoy: " : "Cerrados el " + selectedDay + ": ") + picks.filter(closedOnDay).length
    : "No se pudieron cargar los cierres del día. Vuelve a actualizar.";
  const cancelled = Reportes.cancelledFolios(board);
  const plan = Listas.stats(board.lista, picks, cancelled);
  const cancelledInList = (board.lista?.folios.length || 0) - plan.total;
  $("planTitle").textContent = "Lista esperada · " + (practice ? "Práctica · " : "") + selectedDay;
  $("planSummary").textContent = board.lista ? plan.total + " esperados · " + plan.closed + " cerrados · " + plan.open + " abiertos · " + plan.missing.length + " sin escanear"
    : "Pega los folios de Odoo para saber cuáles faltan por escanear.";
  if (cancelledInList) $("planSummary").textContent += " · " + cancelledInList + " cancelados";
  $("planAudit").textContent = board.lista ? "Lista actualizada por " + board.lista.quien + " · " + fmt(board.lista.en, true) : "";
  $("pasteListBtn").disabled = !live || !("lista" in board);
  $("pasteListBtn").hidden = !live;
  $("missingListBtn").hidden = !plan.missing.length;
  $("missingListBtn").setAttribute("aria-pressed", filter === "sin_escanear");
  $("manualAlmacenBtn").hidden = me?.rol !== "admin" || !live;
  $("manualAlmacenBtn").disabled = !board.lista || !Listas.pendingAlmacen(board.lista, picks, blockedFolios()).length;
  const alertMin = board.meta ? board.meta.alerta_min : ALERT_MIN, isLate = p => live && waited(p, now) > alertMin;
  const late = picks.filter(isLate).length, count = {}, oldest = {}, lateIn = {};
  $("goalBox").hidden = false; renderGoal(current, live, now);
  for (const p of picks) {
    const s = groupOf(p); if (isLate(p)) lateIn[s] = (lateIn[s] || 0) + 1; count[s] = (count[s] || 0) + 1;
    if (!isDone(p)) { const t = Date.parse(p.lecturas[stateOf(p)].t); if (!oldest[s] || t < oldest[s]) oldest[s] = t; }
  }
  const done = current.filter(isDone).length;
  $("progress").max = Math.max(current.length, 1); $("progress").value = done;
  $("progressText").textContent = current.length ? (practice ? "De los picks de Práctica: " : "De los picks abiertos el " + selectedDay + ": ") + done + " de " + current.length + " ya cerrados"
    : practice ? "No hay picks escaneados en Práctica" : "No se abrieron picks el " + selectedDay + ". Los cierres de ese día aparecen arriba.";
  if (filter === "tarde" ? !late : filter && !["cerrados_dia", "sin_escanear"].includes(filter) && !names[filter]) filter = "";
  $("lateBtn").hidden = !late; $("lateBtn").setAttribute("aria-pressed", filter === "tarde");
  $("lateBtn").textContent = "Ver " + late + (late === 1 ? " atrasado" : " atrasados");

  const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.stage : "";
  $("flow").replaceChildren(...Object.entries(names).map(([k, n]) => {
    const b = el("button", undefined, "stage" + (lateIn[k] ? " late" : "")); b.type = "button"; b.dataset.stage = k; b.setAttribute("aria-pressed", filter === k);
    const mins = oldest[k] ? Math.max(0, Math.floor((now - oldest[k]) / 60000)) : 0;
    const wait = live && oldest[k] ? "El más antiguo: " + (mins < 120 ? mins + " min" : Math.floor(mins / 60) + " h") + (lateIn[k] ? " · " + lateIn[k] + (lateIn[k] === 1 ? " espera" : " esperan") + " más de " + alertMin + " min" : "") : "";
    b.append(el("span", n), el("b", String(count[k] || 0)), el("small", wait)); return b;
  }));
  if (focus) { const b = $("flow").querySelector('[data-stage="' + focus + '"]'); if (b) b.focus({ preventScroll: true }); }

  $("cols").replaceChildren(...["Folio", "Apertura", "Estado", ...steps.map(e => e.nombre)].map(t => el("th", t)));
  const q = canon($("search").value);
  renderCancellations(live, q);
  const shown = picks.filter(p => (!filter || (filter === "tarde" ? isLate(p) : filter === "cerrados_dia" ? closedOnDay(p) : groupOf(p) === filter)) && (!q || canon(p.folio).includes(q)));
  const missing = !filter || filter === "sin_escanear" ? plan.missing.filter(code => !q || code.includes(q)) : [];
  $("rows").replaceChildren(...shown.map(p => {
    const tr = el("tr", undefined, isLate(p) ? "late" : ""), st = el("td"), s = stateOf(p);
    st.append(el("span", names[groupOf(p)], "pill" + (isDone(p) ? " done" : "")));
    tr.append(el("td", p.folio), el("td", practice ? "Práctica" : p.dia), st);
    for (const e of steps) {
      const r = p.lecturas[e.id], td = el("td", r ? fmt(r.t, true) + " · " + r.quien + (r.manual ? " · Captura manual" : "") + (r.dudosa ? " · Revisar hora" : "") : p.etapas.includes(e.id) ? "—" : "No aplica");
      if (r?.manual) td.title = r.motivo_manual || "Captura manual del administrador";
      if (r && s === e.id) { // Sólo se puede corregir la última etapa registrada.
        const b = el("button", "Corregir"); b.type = "button"; b.dataset.fix = r.id;
        b.dataset.label = p.folio + " · " + e.nombre + " · " + r.quien; td.append(b);
      }
      tr.append(td);
    }
    return tr;
  }));
  for (const code of missing) {
    const tr = el("tr");
    tr.append(...[code, "—", "Sin escanear · lista esperada", ...steps.map(() => "—")].map(t => el("td", t)));
    $("rows").append(tr);
  }
  $("emptyRows").hidden = shown.length + missing.length > 0;
  $("emptyRows").textContent = picks.length || plan.total ? "Ningún pick coincide con esta búsqueda." : "Aquí aparecerán los picks cuando almacén los escanee.";
  $("reviewBox").hidden = !board.revisar.length;
  $("review").replaceChildren(...board.revisar.map(c => {
    const tr = el("tr"), td = el("td"), b = el("button", "Descartar"); b.type = "button";
    b.dataset.drop = c.id; b.dataset.label = c.folio + " · " + c.etapa + " · " + c.quien; td.append(b);
    tr.append(...[c.folio, c.etapa, c.quien, fmt(c.t, true) + (c.dudosa ? " · Revisar hora" : ""), c.mensaje].map(x => el("td", x)), td); return tr;
  }));
  $("fixes").replaceChildren(...board.correcciones.map(c => {
    const tr = el("tr"); tr.append(...[c.tipo || "Corrección", fmt(c.t, true), c.folio, c.etapa, c.escaneo, c.corrigio, c.motivo].map(x => el("td", x))); return tr;
  }));
  $("emptyFixes").hidden = board.correcciones.length > 0;
}
async function boardExcel() {
  const p = practice, d = day || null; $("exportBtn").disabled = true;
  try { Reportes.download(await rpc("reporte", { p_dia: d, p_practica: p })); }
  catch (e) { notice(why(e)); }
  $("exportBtn").disabled = !board || (!board.picks.length && !board.lista?.folios.length);
}
async function saveGoal() {
  try {
    await rpc("guardar_meta", { p_practica: practice, p_total: Number($("goalTotal").value), p_limite: $("goalTime").value, p_alerta: Number($("goalAlert").value) });
    $("goalDialog").close(); loadBoard();
  } catch (e) { $("goalMsg").textContent = why(e); }
}

async function resetPractice() {
  if (!practice) return;
  if (Date.now() - resetArmed > 6000) {
    resetArmed = Date.now(); $("resetBtn").textContent = "Confirmar: reiniciar práctica";
    setTimeout(() => { $("resetBtn").textContent = "Reiniciar práctica"; }, 6000); return;
  }
  resetArmed = 0; $("resetBtn").textContent = "Reiniciar práctica";
  try { await rpc("reiniciar_practica"); $("resetMsg").textContent = "La práctica volvió a empezar."; loadBoard(); }
  catch (e) { $("resetMsg").textContent = why(e); }
}

// ------------------------------------------------------------ Reportes
async function online(offlineMessage = "Necesitas internet para ver o descargar reportes") {
  const s = await session();
  if (s === "login") throw { code: "P0001", message: "Tu sesión terminó. Toca tu clave y vuelve a entrar" };
  if (s !== "ok") throw { code: "P0001", message: offlineMessage };
}
async function loadBackupInfo() {
  $("backupBox").hidden = !me || me.rol !== "admin";
  if ($("backupBox").hidden) return;
  try {
    const x = await rpc("ultimo_respaldo"), old = !x || Date.now() - Date.parse(x.en) > BACKUP_MS;
    $("backupBox").className = "goal noprint" + (old ? " atrasado" : " a-tiempo");
    $("backupText").textContent = (x ? "Último respaldo generado: " + fmt(x.en, true) + " · " + x.quien + ". " : "Todavía no se ha generado un respaldo. ")
      + "Incluye Práctica y Operación, pero no contraseñas. Contiene correos: guárdalo en un lugar privado, fuera de esta computadora.";
  } catch (e) { $("backupText").textContent = why(e); }
}
async function backup() {
  $("backupBtn").disabled = true; $("backupText").textContent = "Preparando el respaldo…";
  try {
    await online();
    const { data, error } = await limit(sb.rpc("respaldo"), 60000);
    if (error) throw error;
    // Revisa que no falten registros antes de descargarlo.
    if (!Reportes.validBackup(data)) throw { code: "P0001", message: "El respaldo llegó incompleto. No se descargó. Inténtalo otra vez" };
    const a = el("a"), url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    a.href = url; a.download = "respaldo-surtido-" + new Date(data.generado).toLocaleString("sv-SE", { timeZone: TZ }).replace(" ", "-").replace(/:/g, "") + ".json"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    await loadBackupInfo();
    $("repMsg").textContent = "Se preparó la descarga con " + data.conteos.picks + " picks y " + data.conteos.recepciones + " registros recibidos. Comprueba que el archivo se haya guardado y cópialo a otro lugar seguro.";
  } catch (e) { await loadBackupInfo(); $("repMsg").textContent = why(e); }
  $("backupBtn").disabled = false;
}
async function loadReport() {
  if (view() !== "reportes" || (report && report.guardado)) return;
  const req = ++repReq;
  try {
    await online();
    if (req !== repReq) return;
    const r = await rpc("reporte", { p_dia: practice ? null : repDay || null, p_practica: practice });
    if (req !== repReq) return;
    report = r; $("repMsg").textContent = ""; renderReport();
  } catch (e) { if (req === repReq) { report = null; renderReport(); $("repMsg").textContent = why(e); } }
}
async function loadReports() {
  const p = practice;
  try {
    const list = await rpc("listar_reportes", { p_practica: p });
    if (p !== practice || view() !== "reportes") return;
    $("repList").replaceChildren(...list.map(x => {
      const tr = el("tr"), td = el("td");
      for (const [k, t] of [["ver", "Ver"], ["excel", "Excel"]]) { const b = el("button", t); b.type = "button"; b.dataset.rep = x.id; b.dataset.act = k; td.append(b); }
      tr.append(...[p ? "Práctica" : x.dia, fmt(x.creado_en, true), x.quien, x.cerrados, x.pendientes].map(v => el("td", String(v))), td); return tr;
    }));
    $("repEmpty").hidden = list.length > 0;
  } catch (e) { $("repMsg").textContent = why(e); }
}
function renderReport() {
  const r = report, ready = !!r;
  $("repBody").hidden = !ready; $("repExcel").disabled = $("repPrint").disabled = !ready;
  $("repSave").hidden = isFloor(); $("repSave").disabled = !ready || !!r.guardado; $("repLive").hidden = !ready || !r.guardado;
  if (!ready) { $("repDay").value = repDay; return; }
  $("repDay").value = r.dia;
  $("repTitle").textContent = r.practica ? "Reporte de Práctica" : "Reporte del " + r.dia;
  $("repInfo").textContent = r.guardado ? "Copia guardada: " + fmt(r.guardado, true) : "Datos actuales: " + fmt(r.generado, true) + " · Este reporte todavía no se ha guardado.";
  $("repWarn").hidden = !!r.guardado;
  const left = pending().length;
  $("repWarn").textContent = (left ? "Este teléfono tiene " + left + (left === 1 ? " lectura sin subir que no aparece aquí. " : " lecturas sin subir que no aparecen aquí. ") : "") + "Antes de guardarlo o descargarlo, confirma que todos los teléfonos digan “Todo subido”. El reporte sólo incluye lo que ya llegó al servidor.";
  const rows = (id, list) => $(id).replaceChildren(...list.map(v => { const tr = el("tr"); tr.append(...v.map(x => el("td", String(x)))); return tr; }));
  rows("repSummary", Reportes.summary(r));
  renderCharts(r);
  const plan = Reportes.listStats(r);
  $("repPlanText").textContent = r.lista ? plan.total + " esperados · " + plan.closed + " ya cerrados · " + plan.open + " abiertos · " + plan.missing.length + " sin escanear. Estado al generar este reporte."
    : "lista" in r ? "No se cargó una lista para esta fecha." : "Esta copia se guardó antes de incluir listas esperadas.";
  rows("repPlanRows", Reportes.listRows(r));
  $("repPlanTable").hidden = !r.lista;
  rows("repPeople", r.personas.map(p => [p.clave, p.etapa, p.lecturas, fmt(p.primera, true), fmt(p.ultima, true)]));
  const names = Object.fromEntries(r.etapas.map(e => [e.id, e.estado])), open = [...r.anteriores, ...r.picks].filter(p => !isDone(p));
  rows("repOpen", open.map(p => [p.folio, r.practica ? "Práctica" : p.dia, names[stateOf(p)]]));
  $("repCancelBox").hidden = !r.cancelaciones?.length;
  rows("repCancelRows", Reportes.cancellationRows(r, t => fmt(t, true)));
  $("repNoOpen").hidden = open.length > 0;
  $("repNoOpen").textContent = r.pendientes_completos === true ? "No hay picks pendientes de cerrar." : "Esta copia no incluye todos los pendientes acumulados.";
}
function renderCharts(r) {
  const c = Reportes.charts(r), box = $("repCharts");
  box.replaceChildren();
  const svg = (tag, attrs) => {
    const x = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, String(v));
    return x;
  };
  function card(title, data, empty, note) {
    const section = el("section", undefined, "report-chart");
    section.append(el("h3", title));
    if (!data) { section.append(el("p", empty, "muted")); box.append(section); return; }
    const max = Math.max(1, ...data.map(x => x.value));
    const list = el("ul", undefined, "chart-bars");
    for (const { label, value } of data) {
      const row = el("li"), heading = el("div", undefined, "chart-value");
      heading.append(el("span", label), el("strong", String(value)));
      const bar = svg("svg", { viewBox: "0 0 100 8", preserveAspectRatio: "none", "aria-hidden": "true", class: "chart-bar" });
      bar.append(svg("rect", { width: 100, height: 8, rx: 2, class: "chart-track" }), svg("rect", { width: value / max * 100, height: 8, rx: 2, class: "chart-fill" }));
      row.append(heading, bar); list.append(row);
    }
    if (!data.length) section.append(el("p", "Todavía no hay cierres en esta fecha.", "muted"));
    section.append(list, el("p", note, "muted chart-note")); box.append(section);
  }
  card(r.practica ? "Movimientos de Práctica" : "Movimientos del día", c.movements, "Sin datos.", r.practica ? "Incluye todas las lecturas válidas de Práctica." : "Empacado puede recibir picks abiertos en días anteriores.");
  card("Pendientes por antigüedad", c.aging, r.practica ? "Este gráfico diario está disponible en Operación." : "Esta copia no contiene todos los pendientes. No se puede calcular su antigüedad completa.", "Picks escaneados que siguen abiertos al generar el reporte; no incluye la lista sin escanear.");
  card("Cierres por hora", c.hours?.filter(x => x.value), r.practica ? "Este gráfico diario está disponible en Operación." : "Esta copia no contiene el detalle completo de cierres por hora.", "Hora de Ciudad de México. Las horas que no aparecen tienen 0 cierres; un reloj dudoso usa la hora de recepción.");
}
async function saveReport() {
  const r = report, p = practice; if (!r || r.guardado) return;
  $("repSave").disabled = true; $("repMsg").textContent = "Guardando…";
  try {
    const id = await rpc("guardar_reporte", { p_dia: p ? null : r.dia, p_practica: p });
    if (p !== practice) return;
    $("repMsg").textContent = "Se guardó el reporte."; loadReports();
    await openReport(id, "ver");
  } catch (e) {
    $("repMsg").textContent = e && e.code === "P0001" ? why(e) : "No se pudo confirmar si se guardó. Revisa Reportes guardados antes de intentarlo otra vez.";
    loadReports(); renderReport();
  }
}
async function openReport(id, act) {
  const req = act === "ver" ? ++repReq : 0, p = practice;
  try {
    const r = await rpc("leer_reporte", { p_id: Number(id) });
    if (act === "excel") { Reportes.download(r); return; }
    if (req !== repReq || p !== practice) return;
    report = r; repDay = r.practica ? "" : r.dia; renderReport(); $("repTitle").scrollIntoView({ block: "center" });
  } catch (e) { $("repMsg").textContent = why(e); }
}

// ------------------------------------------------------------ Usuarios
async function loadUsers() {
  try {
    const list = await rpc("listar_usuarios");
    if (view() !== "usuarios") return;
    $("users").replaceChildren(...list.map(u => {
      const tr = el("tr"), clave = el("input"), rol = el("select"), activo = el("input"), save = el("button", "Guardar");
      clave.value = u.clave || ""; clave.maxLength = 20; clave.size = 8; clave.setAttribute("aria-label", "Clave de " + u.correo);
      rol.setAttribute("aria-label", "Rol de " + u.correo);
      for (const [v, n] of [["", "Sin rol"], ...ROLES]) { const o = el("option", n); o.value = v; rol.append(o); }
      rol.value = u.rol || ""; activo.type = "checkbox"; activo.checked = u.activo; activo.setAttribute("aria-label", "Cuenta activa de " + u.correo);
      save.type = "button";
      save.onclick = async () => {
        save.disabled = true;
        try {
          await rpc("guardar_usuario", { p_id: u.id, p_clave: clave.value, p_rol: rol.value || null, p_activo: activo.checked });
          $("userMsg").textContent = "Se guardaron los cambios de " + u.correo + ".";
          if (u.yo) await refreshProfile(); else await loadUsers();
        } catch (e) { $("userMsg").textContent = why(e); }
        save.disabled = false;
      };
      for (const x of [clave, rol, activo, save]) { const td = el("td"); td.append(x); tr.append(td); }
      tr.prepend(el("td", u.correo + (u.yo ? " (tú)" : "")));
      return tr;
    }));
  } catch (e) { $("userMsg").textContent = why(e); }
}

// ------------------------------------------------------------ Eventos
$("loginForm").onsubmit = async e => {
  e.preventDefault(); if (!sb || $("loginBtn").disabled) return;
  $("loginBtn").disabled = true; $("loginMsg").textContent = "";
  try {
    const { error } = await limit(sb.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value }));
    $("password").value = "";
    if (error) $("loginMsg").textContent = error.status === 429 ? "Hubo demasiados intentos. Espera unos minutos."
      : error.status === 400 ? "El correo o la contraseña no coinciden." : "No se pudo entrar. Revisa la conexión.";
    else {
      const p = await rpc("mi_perfil");
      if (p) { draft = p; phase = "crear"; route(); $("pin1").focus(); }
      else { await limit(sb.auth.signOut({ scope: "local" }), 5000).catch(() => {}); $("loginMsg").textContent = "Tu cuenta todavía no está activa. Pide al administrador que la active."; }
    }
  } catch { $("loginMsg").textContent = "No se pudo entrar. Revisa la conexión."; }
  $("loginBtn").disabled = false;
};
$("createForm").onsubmit = async e => {
  e.preventDefault(); if (!draft || $("createBtn").disabled) return;
  const a = $("pin1").value, weak = Local.weakPin(a);
  if (weak || a !== $("pin2").value) { $("createMsg").textContent = weak || "Los PIN no coinciden."; return; }
  $("createBtn").disabled = true; $("createMsg").textContent = "Protegiendo tu acceso…";
  try {
    await Local.createPin(a, draft);
    const p = draft; draft = null; $("pin1").value = $("pin2").value = ""; $("createMsg").textContent = "";
    await enter(p, true);
  } catch { $("createMsg").textContent = "No se pudo guardar el PIN. Revisa el espacio libre del teléfono."; }
  $("createBtn").disabled = false;
};
$("pinForm").onsubmit = async e => {
  e.preventDefault(); if ($("pinBtn").disabled) return;
  $("pinBtn").disabled = true; $("pinMsg").textContent = "Revisando…";
  const pin = $("pin").value; $("pin").value = "";
  try {
    const r = await Local.unlock(pin);
    if (r.borrado) { makeClient(); await showLogin(r.error); }
    else if (r.error) { $("pinMsg").textContent = r.error; $("pin").focus(); }
    else { $("pinMsg").textContent = ""; makeClient(); await enter(r.perfil, false); }
  } catch { $("pinMsg").textContent = "No se pudo abrir. Vuelve a intentarlo."; }
  $("pinBtn").disabled = false;
};
// Antes de borrar el acceso sin señal, comprueba que se pueda volver a entrar.
async function passwordAgain(say) {
  if (await reachable()) await endAccess("");
  else say("Necesitas internet para entrar con tu contraseña. Tu acceso con PIN sigue guardado.");
}
$("forgotBtn").onclick = () => passwordAgain(t => { $("pinMsg").textContent = t; });
$("reloginBtn").onclick = () => passwordAgain(t => { $("syncText").textContent = t; });
for (const id of ["accountBtn", "syncChip"]) $(id).onclick = () => {
  outArmed = 0; $("logoutBtn").textContent = "Cerrar sesión"; $("accountDialog").showModal(); renderAccount();
};
$("syncBtn").onclick = () => sync();
$("lockBtn").onclick = () => restart("");
$("logoutBtn").onclick = async () => {
  if (Date.now() - outArmed > 8000) {
    const n = pending().length; outArmed = Date.now();
    $("logoutBtn").textContent = n ? "Confirmar: dejar " + n + " sin subir en este teléfono" : "Confirmar: cerrar sesión";
    return;
  }
  $("logoutBtn").disabled = true;
  await saving; await work;
  await limit(sb.auth.signOut({ scope: "local" }), 5000).catch(() => {});
  await endAccess("");
};
$("passBtn").onclick = () => { $("accountDialog").close(); $("passMsg").textContent = ""; $("newPass").value = ""; $("passDialog").showModal(); };
$("passForm").onsubmit = async e => {
  e.preventDefault();
  try {
    const { error } = await limit(sb.auth.updateUser({ password: $("newPass").value }));
    $("newPass").value = "";
    if (error) $("passMsg").textContent = "No se cambió. Revisa tu conexión, usa otra contraseña o entra de nuevo e inténtalo otra vez.";
    else { $("passDialog").close(); notice("Se cambió tu contraseña."); }
  } catch { $("passMsg").textContent = "No se pudo confirmar el cambio. Revisa la conexión."; }
};
document.querySelectorAll("[data-close]").forEach(b => { b.onclick = () => b.closest("dialog").close(); });
document.querySelectorAll("dialog").forEach(d => d.addEventListener("close", focusScan));
$("modePractice").onclick = () => setMode(true);
$("modeLive").onclick = () => setMode(false);
function submitScan() { const v = $("scanInput").value; $("scanInput").value = ""; capture(v); }
$("scanForm").onsubmit = e => { e.preventDefault(); submitScan(); };
$("scanInput").onkeydown = e => { if (e.key === "Tab" && !e.shiftKey && $("scanInput").value) { e.preventDefault(); submitScan(); } };
bindCamera(floorCamera, isPick, capture, () => {
  shown = ""; result("dup", "Hay varios códigos", "Acerca la cámara a un solo pick.");
});
$("undoBtn").onclick = async () => { $("undoBtn").disabled = true; await undo(); focusScan(); };
$("typeBtn").onclick = () => {
  const on = $("scanInput").inputMode === "none"; $("scanInput").inputMode = on ? "text" : "none";
  $("typeBtn").setAttribute("aria-pressed", on); $("scanInput").blur(); focusScan();
};
$("v-escanear").addEventListener("click", e => { if (!e.target.closest("button,input,label")) focusScan(); });
$("dayInput").onchange = e => { day = e.target.value === today ? "" : e.target.value; board = null; renderBoard(); loadBoard(); };
$("flow").onclick = e => { const b = e.target.closest("[data-stage]"); if (b) { filter = filter === b.dataset.stage ? "" : b.dataset.stage; renderBoard(); } };
$("search").oninput = renderBoard;
$("clearFilter").onclick = () => { filter = ""; $("search").value = ""; renderBoard(); };
$("exportBtn").onclick = boardExcel;
$("lateBtn").onclick = () => { filter = filter === "tarde" ? "" : "tarde"; renderBoard(); };
$("closedDayBtn").onclick = () => { filter = filter === "cerrados_dia" ? "" : "cerrados_dia"; renderBoard(); };
$("missingListBtn").onclick = () => { filter = filter === "sin_escanear" ? "" : "sin_escanear"; renderBoard(); };
function previewList() {
  const parsed = Listas.parse($("listPaste").value), replacing = $("listMode").value === "reemplazar";
  $("listReasonWrap").hidden = !replacing;
  $("listReason").required = replacing; $("listReason").minLength = replacing ? 5 : 0;
  const existing = new Set(listContext?.folios || []), already = parsed.folios.filter(f => existing.has(f)).length;
  $("listPreview").textContent = parsed.folios.length + " folios únicos · " + parsed.repeated + " repetidos omitidos · " + already + " ya están en la lista."
    + (parsed.invalid.length ? " Revisa los renglones " + parsed.invalid.slice(0, 8).join(", ") + ": pega sólo una columna de folios, sin encabezado." : "")
    + (parsed.tooMany ? " El máximo es 20,000 picks." : "")
    + (replacing ? " Se reemplazará la lista esperada; las lecturas e historial se conservan." : " Se agregarán a la lista actual, omitiendo los ya cargados.");
  $("listSave").disabled = listSaving || !parsed.folios.length || !!parsed.invalid.length || parsed.tooMany;
  $("listSave").textContent = "Guardar " + parsed.folios.length + " picks";
  return parsed;
}
$("pasteListBtn").onclick = () => {
  if (!board || (day && day !== today)) return;
  listContext = { day: today, practice, version: board.lista?.id || 0, uid: me?.id, folios: board.lista?.folios || [] };
  $("listPaste").value = $("listReason").value = $("listMsg").textContent = "";
  $("listMode").value = "agregar";
  $("listContext").textContent = (practice ? "PRÁCTICA · NO CUENTA EN OPERACIÓN" : "OPERACIÓN") + " · " + today;
  previewList(); $("listDialog").showModal();
};
$("listPaste").oninput = previewList; $("listMode").onchange = previewList;
$("listForm").onsubmit = async e => {
  e.preventDefault();
  if (listSaving || !listContext) return;
  const parsed = previewList(); if ($("listSave").disabled) return;
  const c = { ...listContext };
  listSaving = true; $("listSave").disabled = true; $("listMsg").textContent = "";
  const fields = [...$("listForm").querySelectorAll("input,textarea,select,button")];
  const replacing = $("listMode").value === "reemplazar", reason = $("listReason").value.trim();
  fields.forEach(x => { x.disabled = true; });
  try {
    await online();
    await rpc("guardar_lista_dia", { p_dia: c.day, p_practica: c.practice, p_folios: parsed.folios,
      p_version: c.version, p_reemplazar: replacing, p_motivo: reason });
    if (c.uid !== me?.id || c.practice !== practice) return;
    $("listDialog").close(); filter = ""; await loadBoard();
    notice("Lista guardada. Los folios aparecen como esperados y avanzan al escanearlos.");
  } catch (error) { $("listMsg").textContent = error?.code === "P0001" || error?.code === "42501" ? why(error) : "No se pudo confirmar si se guardó. Conserva el texto, cierra esta ventana y revisa la lista del tablero antes de intentar otra vez."; }
  finally { listSaving = false; fields.forEach(x => { x.disabled = false; }); previewList(); }
};
$("listDialog").addEventListener("cancel", e => { if (listSaving) e.preventDefault(); });
// ------------------------------------------------------------ Entregas manuales del administrador
function previewManual() {
  const c = manualContext; if (!c) return;
  const count = c.selected.size, reason = $("manualReason").value.trim();
  $("manualCount").textContent = count + " seleccionados de " + c.available.length + " pendientes. Máximo 1,000 por captura.";
  $("manualSave").disabled = manualSaving || !count || count > 1000 || reason.length < 5 || !$("manualConfirm").checked;
  $("manualSave").textContent = c.request ? "Reintentar la misma captura" : "Confirmar " + count + " entregas";
}
function renderManualPicks() {
  const c = manualContext;
  $("manualPicks").replaceChildren(...c.available.map(folio => {
    const label = el("label"), check = el("input"); check.type = "checkbox"; check.value = folio; check.checked = c.selected.has(folio);
    check.onchange = () => {
      if (check.checked) c.selected.add(folio); else c.selected.delete(folio);
      c.request = null; previewManual();
    };
    label.append(check, el("span", folio)); return label;
  }));
  previewManual();
}
$("manualAlmacenBtn").onclick = () => {
  if (me?.rol !== "admin" || !board?.lista || (day && day !== today)) return;
  manualContext = { uid: me.id, day: today, practice, listId: board.lista.id,
    available: Listas.pendingAlmacen(board.lista, board.picks, blockedFolios()), selected: new Set(), request: null };
  $("manualForm").querySelectorAll("input,button").forEach(x => { x.disabled = false; });
  $("manualCode").value = $("manualReason").value = $("manualMsg").textContent = $("manualCodeMsg").textContent = "";
  $("manualConfirm").checked = false;
  $("manualContext").textContent = (practice ? "PRÁCTICA · NO CUENTA EN OPERACIÓN" : "OPERACIÓN") + " · " + today + " · Captura: " + me.clave;
  $("manualSelectAll").disabled = manualContext.available.length > 1000;
  renderManualPicks(); $("manualDialog").showModal(); $("manualCode").focus();
};
function selectManualCode() {
  const c = manualContext; if (!c || c.request || manualSaving) return;
  const parsed = Listas.parse($("manualCode").value); $("manualCode").value = "";
  if (parsed.invalid.length || parsed.folios.length !== 1) { $("manualCodeMsg").textContent = "Ese código no parece un pick. Escanea o escribe un solo folio."; return; }
  const folio = parsed.folios[0];
  if (!c.available.includes(folio)) { $("manualCodeMsg").textContent = "Ese folio no está pendiente de Almacén en esta lista. Revisa el tablero."; return; }
  c.selected.add(folio); renderManualPicks(); $("manualCodeMsg").textContent = folio + " seleccionado; falta confirmar la entrega."; $("manualCode").focus();
}
$("manualAdd").onclick = selectManualCode;
$("manualCode").onkeydown = e => { if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey && e.target.value)) { e.preventDefault(); selectManualCode(); } };
$("manualSelectAll").onclick = () => { const c = manualContext; if (!c || c.request || c.available.length > 1000) return; c.selected = new Set(c.available); renderManualPicks(); };
$("manualClear").onclick = () => { if (!manualContext || manualContext.request) return; manualContext.selected.clear(); renderManualPicks(); };
$("manualReason").oninput = previewManual; $("manualConfirm").onchange = previewManual;
$("manualDialog").addEventListener("cancel", e => { if (manualSaving) e.preventDefault(); });
$("manualForm").onsubmit = async e => {
  e.preventDefault(); previewManual();
  const c = manualContext; if (!c || $("manualSave").disabled || c.uid !== me?.id || c.practice !== practice) return;
  if (!c.request) c.request = { p_dia: c.day, p_practica: c.practice, p_lista_id: c.listId,
    p_lecturas: [...c.selected].sort().map(folio => ({ id: crypto.randomUUID(), folio })), p_motivo: $("manualReason").value.trim(), p_confirmar: true };
  manualSaving = true;
  const fields = [...$("manualForm").querySelectorAll("input,button")]; fields.forEach(x => { x.disabled = true; });
  $("manualMsg").textContent = "Registrando entregas…";
  try {
    await online();
    const result = await rpc("registrar_entregas_almacen", c.request);
    if (!Listas.validManualReply(c.request.p_lecturas, result)) throw { code: "respuesta_incompleta" };
    if (c.uid !== me?.id || c.practice !== practice) return;
    const count = state => result.filter(x => x.estado === state).length;
    $("manualDialog").close(); filter = ""; await loadBoard();
    notice("Entrega de Almacén registrada: " + count("aplicada") + ". Ya registrados: " + count("duplicada") + "." + (count("anulada") ? " Capturas anuladas después: " + count("anulada") + ". No se volvieron a aplicar." : "") + " La captura quedó a tu cuenta de administrador.");
  } catch (error) {
    const definite = error?.code === "P0001" || error?.code === "42501";
    $("manualMsg").textContent = definite ? why(error) : "No se pudo confirmar la respuesta. Reintenta la misma captura: no se duplicará. También puedes cerrar y revisar el tablero antes de volver a seleccionar.";
    if (definite) c.request = null;
  } finally {
    manualSaving = false;
    if (!c.request) fields.forEach(x => { x.disabled = false; });
    $("manualCancel").disabled = false; previewManual();
  }
};

// ------------------------------------------------------------ Cancelaciones
function blockedFolios() {
  return new Set((board.cancelaciones || []).filter(c => !c.rechazada_en).map(c => c.folio));
}
function renderCancellations(live, query) {
  const list = board.cancelaciones;
  $("cancelBox").hidden = !Array.isArray(list);
  if (!Array.isArray(list)) return;
  $("cancelPickBtn").hidden = !live || isFloor();
  const requests = list.filter(Reportes.needsDecision).length;
  const returns = list.filter(c => c.registrada_en && !c.resolucion).length;
  $("cancelSummary").textContent = list.length ? requests + " solicitudes por revisar · " + returns + " cancelaciones por resolver" : "No hay cancelaciones para esta vista.";
  const focused = document.activeElement?.dataset.cancelAction;
  $("cancelRows").replaceChildren(...list.filter(c => !query || c.folio.includes(query)).map(c => {
    const li = el("li");
    li.append(el("strong", c.folio), el("p", Reportes.cancellationStatus(c) + " · " + Reportes.cancellationStage(c)));
    if (c.solicitada_en) li.append(el("p", "Solicitó " + c.solicitada_por + " · " + fmt(c.solicitada_en, true) + " · " + c.motivo_solicitud, "muted"));
    if (c.registrada_en) li.append(el("p", "Confirmó " + c.registrada_por + " · " + fmt(c.registrada_en, true) + " · " + c.motivo, "muted"));
    if (c.rechazada_en) li.append(el("p", "Rechazó " + c.rechazada_por + " · " + fmt(c.rechazada_en, true) + " · " + c.motivo_rechazo, "muted"));
    if (c.resuelta_en) li.append(el("p", "Resolvió " + c.resuelta_por + " · " + fmt(c.resuelta_en, true), "muted"));
    if (live && !isFloor() && !c.rechazada_en && !c.resolucion) {
      const actions = el("div", undefined, "row");
      const options = Reportes.needsDecision(c)
        ? [["confirmar", "Confirmar cancelación"], ["rechazar", "Rechazar solicitud"]]
        : [["resolver", "Registrar resolución"]];
      for (const [action, label] of options) {
        const b = el("button", label); b.type = "button"; b.dataset.cancelAction = c.id + "-" + action;
        b.onclick = () => openCancellation(action, c); actions.append(b);
      }
      li.append(actions);
    }
    return li;
  }));
  if (focused) [...$("cancelRows").querySelectorAll("button")].find(b => b.dataset.cancelAction === focused)?.focus({ preventScroll: true });
}
const CANCEL_ACTIONS = {
  solicitar: ["Solicitar cancelación", "solicitar_cancelacion", "Separa la mercancía y avisa al supervisor. Las nuevas lecturas quedarán en espera hasta que revise la solicitud.", "Confirmo el folio y que se debe revisar antes de continuar."],
  confirmar: ["Confirmar cancelación", "registrar_cancelacion", "Avisa al área que tiene el pick para detener el empaque y la salida.", "Confirmo que este pedido ya se canceló en Odoo o en el canal de venta."],
  rechazar: ["Rechazar solicitud", "rechazar_solicitud_cancelacion", "Las lecturas en espera se podrán aplicar al liberar el proceso.", "Confirmo que el pick puede continuar."],
  resolver: ["Registrar resolución", "resolver_cancelacion", "Si ya salió, conserva el caso pendiente hasta confirmar el regreso físico.", "Confirmo que verifiqué qué pasó con la mercancía."]
};
function openCancellation(action, item) {
  if (action === "solicitar") {
    if (!["almacen", "inventarios"].includes(me?.rol)) return;
  } else if (!["supervisor", "admin"].includes(me?.rol) || (day && day !== today)) return;
  stopCam();
  const [label, , instruction, confirmation] = CANCEL_ACTIONS[action];
  cancelContext = { action, item, uid: me.id, practice, day: today, request: null };
  $("cancelTitle").textContent = action === "confirmar" && !item ? "Registrar cancelación" : label;
  $("cancelMode").textContent = (practice ? "PRÁCTICA" : "OPERACIÓN") + (item ? " · " + item.folio : "");
  $("cancelInstruction").textContent = instruction;
  $("cancelConfirmText").textContent = confirmation;
  $("cancelFolioWrap").hidden = !!item;
  $("cancelRequestReasonWrap").hidden = action !== "solicitar";
  $("cancelReasonWrap").hidden = action === "resolver" || action === "solicitar";
  $("cancelResolutionWrap").hidden = action !== "resolver";
  $("cancelForm").reset(); $("cancelMsg").textContent = "";
  $("cancelFolioMsg").hidden = $("cancelCamMsg").hidden = true;
  $("cancelFolio").inputMode = "none"; $("cancelTypeBtn").setAttribute("aria-pressed", "false");
  if (action === "confirmar" && item) $("cancelReason").value = item.motivo_solicitud;
  previewCancellation(); $("cancelDialog").showModal();
  if (!item) $("cancelFolio").focus();
}
function parseCancellationFolio(raw) {
  const parsed = Listas.parse(raw);
  return parsed.folios.length === 1 && !parsed.invalid.length && !parsed.repeated ? parsed.folios[0] : "";
}
function selectCancellationFolio(raw) {
  const input = $("cancelFolio"), msg = $("cancelFolioMsg"), c = cancelContext;
  if (!c || c.item || !$("cancelDialog").open || input.disabled || closing) return;
  const folio = parseCancellationFolio(raw);
  msg.hidden = false;
  if (!folio) {
    msg.className = "error"; msg.textContent = "Ese código no parece un pick. Escanea un solo folio.";
    input.select();
    return;
  }
  stopCam(); $("cancelCamMsg").hidden = true;
  input.value = folio; $("cancelConfirm").checked = false;
  msg.className = "muted"; msg.textContent = "Folio capturado. Revisa el código y el motivo.";
  previewCancellation();
  $(c.action === "solicitar" ? "cancelRequestReason" : "cancelReason").focus();
}
function previewCancellation() {
  const c = cancelContext; if (!c) return;
  const folio = c.item?.folio || parseCancellationFolio($("cancelFolio").value);
  const reason = c.action === "solicitar" ? $("cancelRequestReason").value : $("cancelReason").value.trim();
  const resolution = $("cancelResolution").value;
  const ready = !!folio && $("cancelConfirm").checked && (c.action === "resolver" ? !!resolution : reason.length >= 5 && reason.length <= 200);
  const frozen = cancelSaving || !!c.request;
  const scanning = camera?.ui === cancelCamera;
  for (const x of $("cancelForm").querySelectorAll("input,select")) x.disabled = frozen;
  $("cancelConfirm").disabled = frozen || scanning;
  $("cancelCamBtn").disabled = $("cancelTypeBtn").disabled = frozen;
  $("cancelClose").disabled = cancelSaving;
  $("cancelSave").disabled = cancelSaving || scanning || (!c.request && !ready);
  $("cancelSave").textContent = c.request ? "Reintentar la misma captura" : CANCEL_ACTIONS[c.action][0];
  return { folio, reason, resolution };
}
$("requestCancelBtn").onclick = () => openCancellation("solicitar");
$("cancelPickBtn").onclick = () => openCancellation("confirmar");
$("cancelFolio").onkeydown = e => {
  if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey && e.currentTarget.value)) {
    e.preventDefault(); selectCancellationFolio(e.currentTarget.value);
  }
};
$("cancelFolio").oninput = () => { $("cancelConfirm").checked = false; $("cancelFolioMsg").hidden = true; };
$("cancelTypeBtn").onclick = () => {
  stopCam();
  const input = $("cancelFolio"), enabled = input.inputMode === "none";
  input.inputMode = enabled ? "text" : "none"; $("cancelTypeBtn").setAttribute("aria-pressed", enabled);
  input.blur(); input.focus();
};
bindCamera(cancelCamera, raw => !!parseCancellationFolio(raw), selectCancellationFolio, () => {
  $("cancelCamMsg").hidden = false; $("cancelCamMsg").textContent = "Acerca la cámara a un solo pick.";
});
$("cancelCamBtn").addEventListener("click", () => { $("cancelConfirm").checked = false; previewCancellation(); });
$("cancelForm").addEventListener("input", previewCancellation);
$("cancelDialog").addEventListener("cancel", e => { if (cancelSaving) e.preventDefault(); });
$("cancelDialog").addEventListener("close", () => { if (camera?.ui === cancelCamera) stopCam(); focusScan(); });
$("cancelForm").onsubmit = async e => {
  e.preventDefault();
  const c = cancelContext, values = previewCancellation();
  if (!c || $("cancelSave").disabled || c.uid !== me?.id || c.practice !== practice) return;
  if (!c.request) {
    const base = { p_id: c.item?.id || crypto.randomUUID(), p_practica: c.practice };
    const registration = { ...base, p_folio: values.folio, p_motivo: values.reason };
    switch (c.action) {
      case "solicitar": c.request = registration; break;
      case "confirmar": c.request = { ...registration, p_dia: c.day, p_confirmar: true }; break;
      case "rechazar": c.request = { ...base, p_motivo: values.reason, p_confirmar: true }; break;
      case "resolver": c.request = { ...base, p_resolucion: values.resolution, p_confirmar: true }; break;
    }
  }
  stopCam(); cancelSaving = true; previewCancellation(); $("cancelMsg").textContent = "Guardando…";
  try {
    await online("Se necesita internet para registrar la cancelación.");
    const x = await rpc(CANCEL_ACTIONS[c.action][1], c.request);
    if (x?.id !== c.request.p_id || x.folio !== values.folio) throw { code: "respuesta_incompleta" };
    $("cancelDialog").close();
    if (c.action === "solicitar") await loadFloorCancellations(); else await loadBoard();
    const message = {
      solicitar: "Solicitud enviada. Avisa al supervisor y separa el pick.",
      confirmar: "Cancelación registrada. Confirma qué pasó con la mercancía en Cancelaciones.",
      rechazar: "Solicitud rechazada. Se liberaron las lecturas en espera.",
      resolver: "Resolución registrada."
    };
    notice(x.folio + " · " + message[c.action]);
  } catch (error) {
    const definite = error?.code === "P0001" || error?.code === "42501";
    $("cancelMsg").textContent = definite ? why(error) : "No llegó la confirmación. Reintenta la misma captura o revisa el estado del folio.";
    if (definite) c.request = null;
  } finally {
    cancelSaving = false; previewCancellation();
  }
};
async function loadFloorCancellations() {
  const btn = $("checkCancellationsBtn"), msg = $("scanCancelMsg"), list = $("scanCancelRows");
  if (btn.disabled || !["almacen", "inventarios"].includes(me?.rol)) return;
  const p = practice, uid = me.id;
  btn.disabled = true; list.hidden = msg.hidden = false; list.replaceChildren(); msg.textContent = "Consultando…";
  try {
    await online("Se necesita internet para consultar las cancelaciones.");
    const rows = await rpc("cancelaciones_pendientes", { p_practica: p });
    if (p !== practice || uid !== me?.id) return;
    msg.textContent = rows.length ? "Actualizado a las " + fmt(Date.now()) : "No hay cancelaciones pendientes ni movimientos de hoy.";
    list.replaceChildren(...rows.map(c => {
      const li = el("li");
      li.append(el("strong", c.folio), el("p", Reportes.cancellationStatus(c) + " · " + Reportes.cancellationStage(c)));
      if (c.motivo_rechazo) li.append(el("p", c.motivo_rechazo, "muted"));
      return li;
    }));
  } catch (error) {
    if (p === practice && uid === me?.id) msg.textContent = why(error);
  } finally { btn.disabled = false; }
}
$("checkCancellationsBtn").onclick = loadFloorCancellations;

$("goalBtn").onclick = () => {
  const m = board && board.meta;
  $("goalTotal").value = m ? m.total : ""; $("goalTime").value = m ? m.limite : ""; $("goalAlert").value = m ? m.alerta_min : ALERT_MIN;
  $("goalMsg").textContent = ""; $("goalDialog").showModal();
};
$("goalForm").onsubmit = e => { e.preventDefault(); saveGoal(); };
$("repDay").onchange = e => { repDay = e.target.value; report = null; $("repMsg").textContent = ""; renderReport(); loadReport(); };
$("repSave").onclick = saveReport;
$("repExcel").onclick = () => { if (report) Reportes.download(report); };
$("backupBtn").onclick = backup;
$("helpPrint").onclick = () => window.print();
$("repPrint").onclick = () => window.print();
$("repLive").onclick = () => { report = null; renderReport(); loadReport(); };
$("repList").onclick = e => { const b = e.target.closest("[data-rep]"); if (b) openReport(b.dataset.rep, b.dataset.act); };
function openFix(kind, id, label) {
  fixing = { kind, id };
  $("fixTitle").textContent = kind === "fix" ? "Corregir lectura" : "Descartar lectura";
  $("fixOk").textContent = kind === "fix" ? "Anular lectura" : "Descartar";
  $("fixText").textContent = label; $("fixReason").value = ""; $("fixMsg").textContent = ""; $("fixDialog").showModal();
}
$("rows").onclick = e => { const b = e.target.closest("[data-fix]"); if (b) openFix("fix", Number(b.dataset.fix), b.dataset.label); };
$("review").onclick = e => { const b = e.target.closest("[data-drop]"); if (b) openFix("drop", b.dataset.drop, b.dataset.label); };
$("fixForm").onsubmit = async e => {
  e.preventDefault();
  try {
    await rpc(fixing.kind === "fix" ? "corregir_lectura" : "descartar_recepcion", { p_id: fixing.id, p_motivo: $("fixReason").value });
    $("fixDialog").close(); loadBoard();
  } catch (x) { $("fixMsg").textContent = why(x); }
};
$("resetBtn").onclick = resetPractice;
addEventListener("hashchange", route);
for (const t of ["pointerdown", "keydown"]) addEventListener(t, () => { touched = Date.now(); }, true);
addEventListener("online", () => { sync(); loadBoard(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { stopCam(); return; }
  tick(); sync(); checkWaiting(); loadBoard(); if (swReg) swReg.update().catch(() => {});
});
async function tick() {
  if (phase !== "app" || closing) return;
  if (await Local.expired().catch(() => false)) { await endAccess("Tu acceso de 12 horas terminó o cambió la hora del teléfono. Las lecturas pendientes siguen guardadas."); return; }
  if (Date.now() - touched > (isFloor() ? 15 : 60) * 60 * 1000) { await restart("La app se bloqueó porque no se estaba usando."); return; }
  if (!document.hidden && Date.now() - checked > PROFILE_MS) { checked = Date.now(); refreshProfile(); }
}
setInterval(tick, 30000);
setInterval(() => { if (!document.hidden) { loadBoard(); checkWaiting(); } }, BOARD_MS);
setInterval(() => { if (phase === "app" && (pending().length || net === "offline")) sync(); }, RETRY_MS);

// ------------------------------------------------------------ Funcionar sin señal y actualizar
$("updateBtn").onclick = async () => {
  if (!swReg || !swReg.waiting) return;
  updating = true; await saving; swReg.waiting.postMessage("actualizar");
};
async function setupOffline() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (updating) restart(""); else renderAccount(); });
  try {
    swReg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
    const offer = () => { if (swReg.waiting && navigator.serviceWorker.controller) $("update").hidden = false; };
    offer();
    swReg.addEventListener("updatefound", () => { const w = swReg.installing; if (w) w.addEventListener("statechange", offer); });
  } catch { /* La cuenta muestra que todavía no puede abrirse sin señal. */ }
}
// Sólo puede estar abierta una vez. Dos ventanas podrían invalidar la sesión entre sí.
function onlyWindow() {
  if (!navigator.locks) return Promise.resolve(false);
  return new Promise(done => {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 3000);
    navigator.locks.request("control-surtido", { signal: stop.signal }, () => { clearTimeout(t); done(true); return new Promise(() => {}); }).catch(() => done(false));
  });
}

(async () => {
  route();
  const bad = configError(window.CONTROL_CONFIG);
  if (!(await onlyWindow())) { notice("La app ya está abierta en otra ventana, o este navegador no es compatible. Usa una sola ventana de Chrome y recarga esta página."); return; }
  setupOffline();
  const msg = store("sessionStorage", "aviso"); store("sessionStorage", "aviso", null);
  if (bad || !window.supabase) { $("loginBtn").disabled = true; await showLogin(bad || "No se pudo cargar la app. Recarga la página."); return; }
  try {
    if (!window.isSecureContext || !crypto.subtle) throw new Error("inseguro");
    await Local.open();
    if (await Local.hasVault()) { phase = "pin"; $("pinMsg").textContent = msg || ""; route(); }
    else { makeClient(); await showLogin(msg || ""); }
  } catch {
    $("loginBtn").disabled = true; phase = "entrar"; route();
    $("loginMsg").textContent = "Este navegador no puede guardar lecturas de forma segura. Usa Chrome actualizado con HTTPS y sin modo incógnito.";
  }
})();
})();
