"use strict";
// Cálculos del tablero y contenido del reporte. No consulta ni guarda datos.
window.Reportes = (() => {
const HOUR = 3600000;
const finalOf = p => p.etapas[p.etapas.length - 1];
const isDone = p => !!p.lecturas[finalOf(p)];
function stateOf(p) {
  for (let i = p.etapas.length - 1; i >= 0; i--) if (p.lecturas[p.etapas[i]]) return p.etapas[i];
  return "pendiente";
}
// Compara lo cerrado en la última hora con lo que hace falta para llegar a la colecta.
// Con menos de 10 minutos de datos todavía no calcula el ritmo.
function pace(picks, meta, now) {
  const done = picks.filter(isDone), left = Math.max(meta.total - done.length, 0), end = Date.parse(meta.limite_en);
  const r = { total: meta.total, cerrados: done.length, faltan: left, sinEscanear: Math.max(meta.total - picks.length, 0), deMas: Math.max(picks.length - meta.total, 0), ritmo: null, necesario: null };
  const times = done.map(p => Math.min(Date.parse(p.lecturas[finalOf(p)].t), now));
  if (times.length) {
    const first = times.reduce((a, b) => Math.min(a, b)), from = Math.max(first, now - HOUR);
    if (now - from >= 10 * 60000) r.ritmo = Math.round(times.filter(t => t >= from).length / ((now - from) / HOUR));
  }
  if (left && end > now) r.necesario = Math.ceil(left / ((end - now) / HOUR));
  r.estado = !left ? "completo" : end <= now ? "vencida" : r.ritmo === null ? "midiendo" : r.ritmo >= r.necesario ? "a-tiempo" : "atrasado";
  return r;
}
const waited = (p, now) => isDone(p) || stateOf(p) === "pendiente" ? 0 : (now - Date.parse(p.lecturas[stateOf(p)].t)) / 60000;

const title = r => r.practica ? "Práctica" : r.dia;
const n = v => v === null || v === undefined ? null : Number(v);
function summary(r) {
  const s = r.resumen, rows = [
    ["Picks abiertos en el día", n(s.abiertos_en_el_dia)], ["Cerrados", n(s.cerrados)], ["Pendientes de cerrar", n(s.pendientes)],
    ["Meta de picks", r.meta ? n(r.meta.total) : null], ["Hora de colecta", r.meta ? r.meta.limite : null],
    ["Sin escanear según la meta", n(s.sin_escanear)], ["Escaneados de más según la meta", n(s.sobre_la_meta)],
    ["Cerrados antes de la colecta", n(s.cerrados_a_tiempo)],
    ["Minutos entre etapas: promedio", n(s.minutos_promedio)], ["Minutos entre etapas: mediana", n(s.minutos_mediana)],
    ["Minutos entre etapas: máximo", n(s.minutos_maximo)], ["Picks con tiempo medido", n(s.con_tiempo_medido)],
    ["Lecturas con hora por revisar", n(s.horas_dudosas)], ["Correcciones", n(s.correcciones)], ["Descartes", n(s.descartes)],
    ["Lecturas por revisar", n(s.por_revisar)]
  ];
  return rows.map(([a, b]) => [a, b === null ? "Sin dato" : b]);
}
function steps(r) {
  const used = new Set([...r.picks, ...r.anteriores].flatMap(p => p.etapas));
  return r.etapas.filter(e => used.has(e.id));
}
function sheets(r) {
  const D = Excel.date, st = steps(r), names = Object.fromEntries(r.etapas.map(e => [e.id, e.estado]));
  const pickRows = list => [["Folio", "Día", "Estado", "¿Cerrado?", "Minutos entre etapas", ...st.flatMap(e => [e.nombre, e.nombre + " persona", e.nombre + " teléfono", e.nombre + " subida", e.nombre + " revisar hora"])],
    ...list.map(p => {
      const a = p.lecturas[p.etapas[0]], f = p.lecturas[finalOf(p)];
      const min = a && f && p.etapas.length > 1 && !a.dudosa && !f.dudosa ? (Date.parse(f.telefono) - Date.parse(a.telefono)) / 60000 : -1;
      return [p.folio, r.practica ? "Práctica" : p.dia, names[stateOf(p)] || stateOf(p), isDone(p) ? "Sí" : "No", min >= 0 ? Math.round(min * 10) / 10 : null,
        ...st.flatMap(e => { const x = p.lecturas[e.id]; return x ? [D(x.t), x.quien, D(x.telefono), D(x.recibida), x.dudosa ? "Sí" : "No"] : [p.etapas.includes(e.id) ? null : "No aplica", null, null, null, null]; })];
    })];
  const w = [22, 13, 30, 12, 22, ...st.flatMap(() => [21, 20, 21, 21, 24])];
  return [
    { name: "Resumen", widths: [36, 24], rows: [["Dato", "Valor"], ["Reporte", title(r)], ["Generado", D(r.generado)], ["Guardado", r.guardado ? D(r.guardado) : "No guardado"], ...summary(r)] },
    { name: "Picks", widths: w, rows: pickRows(r.picks) },
    { name: "De otros días", widths: w, rows: pickRows(r.anteriores) },
    { name: "Personas", widths: [22, 18, 14, 21, 21], rows: [["Persona", "Etapa", "Lecturas", "Primera", "Última"], ...r.personas.map(p => [p.clave, p.etapa, n(p.lecturas), D(p.primera), D(p.ultima)])] },
    { name: "Cambios", widths: [14, 21, 22, 18, 16, 16, 50], rows: [["Tipo", "Hora", "Folio", "Etapa", "Escaneó", "Hizo el cambio", "Motivo"], ...r.cambios.map(c => [c.tipo, D(c.t), c.folio, c.etapa, c.escaneo, c.corrigio, c.motivo])] },
    { name: "Por revisar", widths: [22, 18, 16, 21, 14, 50], rows: [["Folio", "Etapa", "Escaneó", "Hora del teléfono", "Revisar hora", "Situación"], ...r.revisar.map(c => [c.folio, c.etapa, c.quien, D(c.t), c.dudosa ? "Sí" : "No", c.mensaje])] }
  ];
}
function download(r) {
  const a = document.createElement("a"), url = URL.createObjectURL(Excel.build(sheets(r)));
  a.href = url; a.download = "surtido-" + (r.practica ? "practica-" : "") + r.dia + ".xlsx"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
return { finalOf, isDone, stateOf, pace, waited, summary, sheets, download, title };
})();
