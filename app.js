"use strict";
(() => {
const $ = id => document.getElementById(id);
const TZ = "America/Mexico_City";
const FLOOR = ["almacen", "inventarios", "surtido", "recepcion", "tarima"];
const ROLES = [["almacen", "Almacén"], ["inventarios", "Inventarios"], ["supervisor", "Supervisor"], ["admin", "Administrador"],
  ["surtido", "Surtido (después)"], ["recepcion", "Empaque (después)"], ["tarima", "Tarima (después)"]];
const PICK = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*-[0-9]+$/; // La misma regla que usa el servidor.
const FINAL = ["aplicada", "duplicada", "espera", "rechazada", "descartada"];
const TAGS = { aplicada: ["Subida", "ok"], duplicada: ["Ya estaba", "wait"], espera: ["En espera", "wait"],
  rechazada: ["Rechazada", "bad"], descartada: ["Descartada", "bad"], deshecha: ["Deshecha", "wait"] };
const BOARD_MS = 10000, RETRY_MS = 15000, PROFILE_MS = 10 * 60 * 1000;

const store = (kind, k, v) => { try { const s = window[kind]; return v === undefined ? s.getItem(k) : v === null ? s.removeItem(k) : s.setItem(k, v); } catch { return null; } };
let phase = "cargando", sb = null, me = null, draft = null, practice = store("localStorage", "modo") !== "operacion";
let recs = new Map(), seq = 0, shown = "", net = "ok"; // net: ok, offline, login, permiso o error
let saving = Promise.resolve(), work = Promise.resolve(), syncing = false, again = false;
let day = "", today = "", board = null, boardReq = 0, filter = "", fixing = null, resetArmed = 0, outArmed = 0;
let audio = null, torch = null, camOn = false, touched = Date.now(), checked = 0, swReg = null, updating = false, installer = null, closing = false;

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
  if (isFloor()) return me.etapa ? ["escanear"] : [];
  return me.rol === "admin" ? ["tablero", "usuarios"] : me.rol === "supervisor" ? ["tablero"] : [];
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
  me = profile; touched = Date.now(); checked = fresh ? Date.now() : 0;
  await Local.prune();
  const mine = (await Local.all()).filter(r => r.uid === me.id);
  recs = new Map(mine.map(r => [r.id, r]));
  seq = mine.reduce((m, r) => Math.max(m, r.seq), 0);
  phase = "app"; showStage();
  if (!allowed().length) notice("Tu etapa todavía no está habilitada.");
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
    if (changed) { stopCam(); showStage(); notice(allowed().length ? "" : "Tu etapa todavía no está habilitada."); route(); }
  } catch { /* Se revisará otra vez cuando haya conexión. */ }
}

// ------------------------------------------------------------ Vistas
const view = () => { const ok = allowed(), h = location.hash.slice(1); return ok.includes(h) ? h : ok[0] || ""; };
function route() {
  const ok = allowed(), v = phase === "app" ? view() : phase;
  for (const x of ["entrar", "crear", "pin", "escanear", "tablero", "usuarios"]) $("v-" + x).hidden = x !== v;
  $("nav").hidden = ok.length < 2; $("accountBtn").hidden = phase !== "app";
  $("accountBtn").textContent = me ? me.clave : "";
  $("modeBand").hidden = v !== "escanear" && v !== "tablero";
  document.querySelectorAll("#nav a").forEach(a => {
    const k = a.hash.slice(1); a.hidden = !ok.includes(k);
    if (k === v) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  if (v !== "escanear") stopCam();
  renderMode(); renderChip();
  if (v === "tablero") { renderBoard(); loadBoard(); }
  if (v === "usuarios") loadUsers();
  if (v === "escanear") focusScan();
  if (v === "pin") $("pin").focus();
}
function renderMode() {
  $("modeBand").classList.toggle("practice", practice);
  $("modeText").textContent = practice ? "Práctica: no cuenta" : "Operación real";
  $("modePractice").setAttribute("aria-pressed", practice); $("modeLive").setAttribute("aria-pressed", !practice);
  $("dayWrap").hidden = practice; $("resetWrap").hidden = !practice;
  $("boardTitle").textContent = practice ? "Avance de práctica" : "Avance del día";
}
function setMode(p) {
  if (p === practice) return;
  practice = p; store("localStorage", "modo", p ? "practica" : "operacion");
  board = null; boardReq++; filter = ""; day = ""; shown = ""; $("resetMsg").textContent = ""; notice("");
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
function focusScan() { if (phase === "app" && view() === "escanear" && !camOn && !document.querySelector("dialog[open]")) $("scanInput").focus({ preventScroll: true }); }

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
  if (x.estado === "rechazada" && shown !== id) { feedback("err"); notice(r.codigo + ": " + x.mensaje + ". Avisa al supervisor."); }
  if (shown === id) {
    const kind = x.estado === "aplicada" ? "ok" : x.estado === "rechazada" || x.estado === "descartada" ? "err" : "dup";
    result(kind, r.codigo, x.mensaje + ".", kind === "ok");
  }
  return "ok";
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
  renderAccount();
}
function renderScan() {
  renderChip();
  $("undoBtn").disabled = !undoable();
  const list = mine().filter(r => r.practica === practice).slice(0, 10);
  $("recent").replaceChildren(...list.map(r => {
    const li = el("li"), [t, cls] = r.local === "pendiente" ? (r.mensaje ? ["No se pudo subir", "bad"] : ["Falta subir", "wait"]) : TAGS[r.estado] || ["Subida", "ok"];
    li.append(el("strong", r.codigo), el("span", fmt(r.leida) + " · " + t, "tag " + cls)); return li;
  }));
  $("emptyRecent").hidden = list.length > 0;
}
async function renderAccount() {
  if (phase !== "app" || !me || !$("accountDialog").open) return;
  const n = pending().length;
  $("who").textContent = me.clave;
  $("expiry").textContent = "Tu acceso termina: " + fmt(Local.expires(), true);
  $("syncText").hidden = $("syncBtn").hidden = !isFloor();
  $("syncText").textContent = n ? n + " lecturas por subir. " + NET[net] : net === "login" ? "No hay lecturas por subir. Tu sesión terminó; vuelve a entrar." : "Todo está subido.";
  $("syncBtn").disabled = syncing || !n;
  $("reloginBtn").hidden = net !== "login";
  $("installBtn").hidden = !installer;
  let safe = false;
  try { safe = await navigator.storage.persisted(); } catch { /* No disponible. */ }
  const off = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  $("storageText").textContent = (off ? "Ya puede abrirse sin señal. " : "Todavía no puede abrirse sin señal. Déjala abierta con internet un momento. ")
    + (safe ? "Chrome protege sus datos si falta espacio." : "Chrome podría borrar sus datos si falta espacio. Instala la app y sube las lecturas pronto.");
}

// ------------------------------------------------------------ Cámara
function stopCam() {
  camOn = false; torch = null; Camara.stop($("video"));
  $("cam").hidden = true; $("camBtn").hidden = false; $("torchBtn").hidden = true; $("torchBtn").setAttribute("aria-pressed", false);
}
async function startCam() {
  $("camMsg").hidden = true; $("cam").hidden = false; $("camBtn").hidden = true; camOn = true; $("scanInput").blur();
  try {
    let warned = 0;
    const c = await Camara.start($("video"), isPick, code => {
      if (code) { capture(code); return; }
      if (Date.now() - warned > 3000) { warned = Date.now(); shown = ""; result("dup", "Hay varios códigos", "Acerca la cámara a un solo pick."); }
    });
    if (c && c.torch) { torch = c.torch; $("torchBtn").hidden = false; }
  } catch (e) {
    stopCam(); $("camMsg").hidden = false;
    $("camMsg").textContent = e && e.name === "NotAllowedError" ? "Permite el uso de la cámara en los ajustes de Chrome. También puedes usar la Zebra o el teclado."
      : e && e.message === "sin-soporte" ? "Este navegador no puede leer códigos con la cámara. Usa Chrome en Android, la Zebra o el teclado."
      : "No se pudo abrir la cámara. Cierra otras apps que la estén usando o usa la Zebra.";
  }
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
    board = b; today = b.hoy; notice("");
    $("updated").textContent = "Actualizado: " + fmt(b.ahora);
    renderBoard();
  } catch (e) {
    if (req !== boardReq) return;
    if (!board) $("progressText").textContent = "Se necesita internet para ver el tablero.";
    notice(e && (e.code === "42501" || isAuthError(e)) ? why(e) : board ? "No se pudo actualizar el tablero. Lo que ves puede estar atrasado." : "Se necesita internet para ver el tablero.");
  }
}
const finalOf = p => p.etapas[p.etapas.length - 1];
function stateOf(p) {
  for (let i = p.etapas.length - 1; i >= 0; i--) if (p.lecturas[p.etapas[i]]) return p.etapas[i];
  return "pendiente";
}
const groupOf = p => p.atrasado ? "atrasado" : stateOf(p);
const isDone = p => !!p.lecturas[finalOf(p)];
function model() {
  const used = new Set(board.picks.flatMap(p => p.etapas));
  const steps = board.etapas.filter(e => e.activa || used.has(e.id));
  const names = Object.fromEntries(steps.map(e => [e.id, e.estado]));
  if (board.picks.some(p => p.atrasado)) names.atrasado = "Pendientes de otros días";
  return { steps, names };
}
function renderBoard() {
  $("dayInput").value = day || today; $("exportBtn").disabled = !board || !board.picks.length;
  if (!board) {
    $("progressText").textContent = "Cargando…"; $("progress").value = 0;
    for (const id of ["flow", "cols", "rows", "fixes", "review"]) $(id).replaceChildren();
    $("reviewBox").hidden = true;
    $("emptyRows").hidden = $("emptyFixes").hidden = true;
    return;
  }
  const { steps, names } = model(), picks = board.picks, current = picks.filter(p => !p.atrasado), now = Date.parse(board.ahora);
  const live = practice || !day || day === today;
  const count = {}, oldest = {};
  for (const p of picks) {
    const s = groupOf(p); count[s] = (count[s] || 0) + 1;
    if (!isDone(p)) { const t = Date.parse(p.lecturas[stateOf(p)].t); if (!oldest[s] || t < oldest[s]) oldest[s] = t; }
  }
  const done = current.filter(isDone).length;
  $("progress").max = Math.max(current.length, 1); $("progress").value = done;
  $("progressText").textContent = current.length ? done + " de " + current.length + " picks cerrados"
    : live && !practice ? "Todavía no hay picks escaneados hoy" : "No hay picks escaneados";
  if (filter && !names[filter]) filter = "";

  const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.stage : "";
  $("flow").replaceChildren(...Object.entries(names).map(([k, n]) => {
    const b = el("button", undefined, "stage"); b.type = "button"; b.dataset.stage = k; b.setAttribute("aria-pressed", filter === k);
    const mins = oldest[k] ? Math.max(0, Math.floor((now - oldest[k]) / 60000)) : 0;
    const wait = live && oldest[k] ? "El más antiguo: " + (mins < 120 ? mins + " min" : Math.floor(mins / 60) + " h") : "";
    b.append(el("span", n), el("b", String(count[k] || 0)), el("small", wait)); return b;
  }));
  if (focus) { const b = $("flow").querySelector('[data-stage="' + focus + '"]'); if (b) b.focus({ preventScroll: true }); }

  $("cols").replaceChildren(...["Folio", "Día", "Estado", ...steps.map(e => e.nombre)].map(t => el("th", t)));
  const q = canon($("search").value);
  const shown = picks.filter(p => (!filter || groupOf(p) === filter) && (!q || canon(p.folio).includes(q)));
  $("rows").replaceChildren(...shown.map(p => {
    const tr = el("tr"), st = el("td"), s = stateOf(p);
    st.append(el("span", names[groupOf(p)], "pill" + (isDone(p) ? " done" : "")));
    tr.append(el("td", p.folio), el("td", practice ? "Práctica" : p.dia), st);
    for (const e of steps) {
      const r = p.lecturas[e.id], td = el("td", r ? fmt(r.t, true) + " · " + r.quien + (r.dudosa ? " · Revisar hora" : "") : p.etapas.includes(e.id) ? "—" : "No aplica");
      if (r && s === e.id) { // Sólo se puede corregir la última etapa registrada.
        const b = el("button", "Corregir"); b.type = "button"; b.dataset.fix = r.id;
        b.dataset.label = p.folio + " · " + e.nombre + " · " + r.quien; td.append(b);
      }
      tr.append(td);
    }
    return tr;
  }));
  $("emptyRows").hidden = shown.length > 0;
  $("emptyRows").textContent = picks.length ? "Ningún pick coincide con esta búsqueda." : "Aquí aparecerán los picks cuando almacén los escanee.";
  $("reviewBox").hidden = !board.revisar.length;
  $("review").replaceChildren(...board.revisar.map(c => {
    const tr = el("tr"), td = el("td"), b = el("button", "Descartar"); b.type = "button";
    b.dataset.drop = c.id; b.dataset.label = c.folio + " · " + c.etapa + " · " + c.quien; td.append(b);
    tr.append(...[c.folio, c.etapa, c.quien, fmt(c.t, true) + (c.dudosa ? " · Revisar hora" : ""), c.mensaje].map(x => el("td", x)), td); return tr;
  }));
  $("fixes").replaceChildren(...board.correcciones.map(c => {
    const tr = el("tr"); tr.append(...[fmt(c.t, true), c.folio, c.etapa, c.escaneo, c.corrigio, c.motivo].map(x => el("td", x))); return tr;
  }));
  $("emptyFixes").hidden = board.correcciones.length > 0;
}
function exportCsv() {
  // Evita que Excel interprete el texto como fórmula.
  const safe = v => { v = String(v == null ? "" : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const full = t => new Date(t).toLocaleString("sv-SE", { timeZone: TZ });
  const { steps, names } = model();
  const out = [["Folio", "Día", "Estado", ...steps.flatMap(e => [e.nombre + " hora", e.nombre + " persona", e.nombre + " hora del teléfono", e.nombre + " hora en que subió", e.nombre + " revisar hora"])]];
  for (const p of board.picks) out.push([p.folio, p.dia, names[groupOf(p)], ...steps.flatMap(e => { const r = p.lecturas[e.id]; return r ? [full(r.t), r.quien, full(r.telefono), full(r.recibida), r.dudosa ? "Sí" : ""] : ["", "", "", "", ""]; })]);
  const a = el("a"), url = URL.createObjectURL(new Blob(["﻿" + out.map(r => r.map(safe).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.href = url; a.download = "surtido-" + (practice ? "practica" : day || today) + ".csv"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
$("installBtn").onclick = async () => { const i = installer; installer = null; if (i) { i.prompt(); await i.userChoice; } renderAccount(); };
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installer = e; renderAccount(); });
addEventListener("appinstalled", () => { installer = null; renderAccount(); });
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
$("camBtn").onclick = startCam;
$("camStop").onclick = () => { stopCam(); focusScan(); };
$("torchBtn").onclick = async () => {
  const on = $("torchBtn").getAttribute("aria-pressed") !== "true";
  try { await torch(on); $("torchBtn").setAttribute("aria-pressed", on); } catch { $("torchBtn").hidden = true; }
};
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
$("exportBtn").onclick = exportCsv;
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
  tick(); sync(); loadBoard(); if (swReg) swReg.update().catch(() => {});
});
async function tick() {
  if (phase !== "app" || closing) return;
  if (await Local.expired().catch(() => false)) { await endAccess("Tu acceso de 12 horas terminó o cambió la hora del teléfono. Las lecturas pendientes siguen guardadas."); return; }
  if (Date.now() - touched > (isFloor() ? 15 : 60) * 60 * 1000) { await restart("La app se bloqueó porque no se estaba usando."); return; }
  if (!document.hidden && Date.now() - checked > PROFILE_MS) { checked = Date.now(); refreshProfile(); }
}
setInterval(tick, 30000);
setInterval(() => { if (!document.hidden) loadBoard(); }, BOARD_MS);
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
