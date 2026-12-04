"use strict";
// Cálculos del tablero y contenido del reporte. No consulta ni guarda datos.
window.Reportes = (() => {
const HOUR = 3600000;
const finalOf = p => p.etapas[p.etapas.length - 1];
const isDone = p => !!p.lecturas[finalOf(p)];
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" });
const hourFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Mexico_City", hour: "2-digit", hourCycle: "h23" });
function dayOf(t) {
  const d = new Date(t);
  if (!Number.isFinite(d.getTime())) return "";
  const parts = Object.fromEntries(dayFormat.formatToParts(d).map(x => [x.type, x.value]));
  return [parts.year, parts.month, parts.day].join("-");
}
function closedOn(p, day, practice = false) {
  if (!isDone(p)) return false;
  if (practice) return true;
  // picks_json ya entrega en t la hora efectiva: recepción si el reloj era dudoso.
  const date = new Date(p.lecturas[finalOf(p)].t);
  if (!Number.isFinite(date.getTime())) return false;
  const parts = Object.fromEntries(dayFormat.formatToParts(date).map(x => [x.type, x.value]));
  return [parts.year, parts.month, parts.day].join("-") === day;
}
const boardPicks = b => [...new Map([...(b.picks || []), ...(b.cierres_dia || [])].map(p => [p.folio, p])).values()];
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

// Todos los gráficos usan la misma fotografía que la tabla y el Excel.
function charts(r) {
  const all = boardPicks({ picks: r.picks, cierres_dia: r.anteriores });
  const movements = [["almacen", "Entregados por Almacén"], ["inventarios", "Recibidos por Empacado"]].map(([id, label]) => {
    const name = r.etapas.find(e => e.id === id)?.nombre;
    return { label, value: r.personas.filter(p => p.etapa === name).reduce((sum, p) => sum + Number(p.lecturas), 0) };
  });
  let aging = null;
  if (r.pendientes_completos === true && !r.practica) {
    aging = ["Abiertos el día del reporte", "Abiertos el día anterior", "Abiertos antes"].map(label => ({ label, value: 0 }));
    for (const p of all.filter(p => !isDone(p))) {
      const days = (Date.parse(r.dia + "T00:00:00Z") - Date.parse(p.dia + "T00:00:00Z")) / 86400000;
      if (!Number.isInteger(days) || days < 0) { aging = null; break; }
      aging[Math.min(days, 2)].value++;
    }
  }
  let hours = null;
  if (!r.practica) {
    hours = Array.from({ length: 24 }, (_, i) => ({ label: String(i).padStart(2, "0") + ":00–" + String(i).padStart(2, "0") + ":59", value: 0 }));
    for (const p of all.filter(p => closedOn(p, r.dia))) hours[Number(hourFormat.format(new Date(p.lecturas[finalOf(p)].t)))].value++;
    // Algunas copias antiguas no contienen todos los picks cerrados en esa fecha.
    if (!Array.isArray(r.cancelaciones) && hours.reduce((sum, h) => sum + h.value, 0) !== movements[1].value) hours = null;
  }
  return { movements, aging, hours };
}
const cancelledFolios = r => new Set((r.cancelaciones || []).filter(c => c.registrada_en).map(c => c.folio));
const needsDecision = c => !c.registrada_en && !c.rechazada_en;
function listStats(r) {
  return Listas.stats(r.lista, Listas.merge({ picks: r.picks, cierres_dia: r.anteriores, lista_picks: r.lista_picks }), cancelledFolios(r));
}
function listRows(r) {
  const picks = new Map(Listas.merge({ picks: r.picks, cierres_dia: r.anteriores, lista_picks: r.lista_picks }).map(p => [p.folio, p]));
  const names = Object.fromEntries(r.etapas.map(e => [e.id, e.estado])), cancelled = cancelledFolios(r);
  return (r.lista?.folios || []).map(folio => {
    if (cancelled.has(folio)) return [folio, "Cancelado", "—"];
    const p = picks.get(folio), scanned = p && Object.keys(p.lecturas).length;
    return [folio, scanned ? names[stateOf(p)] || stateOf(p) : "Sin escanear", scanned ? p.dia : "—"];
  });
}
const cancellationStage = c => ({
  recibido: "Recibido por Empacado", entregado: "Entregado por Almacén",
  en_espera: "Lectura en espera", sin_lectura: "Sin lectura aplicada"
})[c.etapa];
function cancellationStatus(c) {
  if (c.rechazada_en) return "Solicitud rechazada";
  if (needsDecision(c)) return "Solicitud por revisar";
  return ({ devuelto: "Devuelto a Almacén", sin_producto: "Sin mercancía apartada" })[c.resolucion] || "Cancelado · por resolver";
}
function cancellationRows(r, date) {
  const when = t => t ? date(t) : "—";
  return (r.cancelaciones || []).map(c => [c.folio, cancellationStage(c), when(c.solicitada_en), c.solicitada_por || "—",
    c.motivo_solicitud || "—", cancellationStatus(c), when(c.registrada_en || c.rechazada_en),
    c.registrada_por || c.rechazada_por || "—", c.motivo || c.motivo_rechazo || "—", when(c.resuelta_en), c.resuelta_por || "—"]);
}
function chartRows(r) {
  const c = charts(r);
  return [["Gráfico", "Categoría", "Picks"],
    ...c.movements.map(x => [r.practica ? "Movimientos de Práctica" : "Movimientos del día", x.label, x.value]),
    ...(c.aging ? c.aging.map(x => ["Pendientes por antigüedad", x.label, x.value]) : [["Pendientes por antigüedad", "No disponible en esta copia", null]]),
    ...(c.hours ? c.hours.map(x => ["Cierres por hora de México", x.label, x.value]) : [["Cierres por hora", "No disponible en esta copia", null]])];
}
// v9.0.1 también puede descargar el formato 2: las 9 tablas originales conservan su lugar.
function validBackup(d) {
  const keys = ["etapas", "perfiles", "picks", "recepciones", "lecturas", "metas", "reportes", "cambios_usuario", "respaldos"];
  if (!d || d.tipo !== "respaldo-control-surtido" || ![1, 2].includes(d.formato) || Object.keys(d.conteos || {}).length !== keys.length) return false;
  if (keys.some(k => !Array.isArray(d.tablas?.[k]) || d.tablas[k].length !== d.conteos[k])) return false;
  if (d.formato === 1) return true;
  const p = d.planificacion || {};
  if (!Array.isArray(p.listas_dia) || p.listas_dia.length !== p.total_listas) return false;
  return !("cancelaciones" in p || "total_cancelaciones" in p)
    || Array.isArray(p.cancelaciones) && p.cancelaciones.length === p.total_cancelaciones;
}

const HELP = [
  [ "Resumen", "Cerrados en el día", "Cierres válidos en esa fecha, incluidos picks abiertos en días anteriores. Usa hora de Ciudad de México; si el reloj era dudoso usa la hora de recepción." ],
  [ "Resumen", "Picks abiertos en el día", "Picks cuya primera lectura válida fue ese día, aunque después se hayan cerrado. En Práctica incluye todas las pruebas." ],
  [ "Resumen", "Cerrados", "De esos picks, los que ya completaron todas sus etapas. Hoy la última es Empacado." ],
  [ "Resumen", "Pendientes de cerrar", "De esos picks, los que todavía no completan todas sus etapas." ],
  [ "Resumen", "Meta de picks y Hora de colecta", "Lo último que guardó el supervisor. Sólo se puede guardar una hora de colecta al día." ],
  [ "Resumen", "Sin escanear según la meta", "La meta menos los picks abiertos ese día. Dice cuántos faltan, pero no cuáles." ],
  [ "Resumen", "Escaneados de más según la meta", "Picks abiertos que pasan de la meta. Revisa si el total es correcto." ],
  [ "Resumen", "Cerrados antes de la colecta", "Picks cerrados antes de esa hora o justo a tiempo. No sirve si hay varias colectas. En Práctica no se calcula." ],
  [ "Resumen", "Minutos entre etapas", "Tiempo entre la primera y la última etapa. Hoy va de Almacén a Empacado. No cuenta lecturas con hora por revisar ni picks que empacado escaneó antes que almacén." ],
  [ "Resumen", "Promedio, mediana y máximo", "El promedio reparte el tiempo entre todos los picks. La mediana es el valor de en medio. El máximo es el tiempo más largo." ],
  [ "Resumen", "Picks con tiempo medido", "Picks usados para calcular los minutos entre etapas." ],
  [ "Resumen", "Lecturas con hora por revisar", "Lecturas hechas con una hora que parecía incorrecta o subidas más de 72 horas después. Para ellas se usa la hora en que se subieron." ],
  [ "Resumen", "Correcciones, Descartes y Por revisar", "Total de cambios y de lecturas por revisar. “Sin dato” significa que ese valor no se calculó." ],
  [ "Picks", "Qué incluye", "Picks que se abrieron ese día. Su estado es el que tenían al crear el reporte." ],
  [ "Picks", "Folio", "Código del pick. Los separadores aparecen como guiones: WH/PICK/1 se muestra como WH-PICK-1." ],
  [ "Picks", "Estado y ¿Cerrado?", "Última etapa registrada y si ya completó todas sus etapas." ],
  [ "Picks", "Nombre de cada etapa", "Hora que usa el reporte. Normalmente es la del teléfono; si parecía incorrecta, es la hora en que se subió." ],
  [ "Picks", "Persona, teléfono y subida", "Cuenta que escaneó, hora del teléfono y hora en que la lectura llegó a Supabase." ],
  [ "Picks", "Origen y motivo de captura", "Registro manual identifica la entrega capturada por un administrador; su hora es la del servidor al confirmar, no la de una lectura del equipo de Almacén. El motivo se conserva en el respaldo y el historial." ],
  [ "Picks", "Revisar hora", "“Sí” indica que la hora del teléfono parecía incorrecta o que la lectura se subió más de 72 horas después." ],
  [ "De otros días", "Qué incluye", "Picks de días anteriores que se cerraron ese día. En el reporte de hoy también aparecen los que siguen abiertos." ],
  [ "Personas", "Qué incluye", "Lecturas válidas hechas ese día por cada cuenta. Si varias personas comparten una cuenta, no se sabe quién escaneó. No la uses por sí sola para evaluar a alguien." ],
  [ "Cambios", "Corrección", "Se anuló una lectura que ya se había contado. También aparece cuando quien escaneó la deshizo." ],
  [ "Cambios", "Descarte", "Se descartó una lectura en espera o rechazada. También aparece cuando quien escaneó deshizo una lectura en espera." ],
  [ "Cancelaciones", "Resolución", "Los picks cancelados salen del avance desde el día de su cancelación. Las lecturas hechas antes se conservan. El reporte identifica quién confirmó la devolución física o que no hubo mercancía apartada." ],
  [ "Por revisar", "no lo ha entregado", "Empacado lo escaneó y la lectura de almacén todavía no ha llegado. El pick no está cerrado. Esta hoja sólo tiene datos en el reporte de hoy; en Práctica incluye todas las pruebas." ],
  [ "Todas", "Intentos duplicados", "No se cuentan ni aparecen en este archivo. Si llegaron a subirse, quedan guardados en Supabase." ],
  [ "Todas", "Lecturas sin subir", "No aparecen. Antes de descargar el archivo, todos los teléfonos deben decir “Todo subido”." ],
  [ "Todas", "Horas", "Todas usan la hora de Ciudad de México." ],
  [ "Todas", "Generado y Guardado", "Generado es la hora de los datos. Si dice “No guardado”, el archivo no viene de una copia fija." ]
];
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
  const all = boardPicks({ picks: r.picks, cierres_dia: r.anteriores });
  rows.unshift([r.practica ? "Cerrados en Práctica" : "Cerrados en el día (incluye anteriores)", all.filter(p => closedOn(p, r.dia, r.practica)).length]);
  if (r.cancelaciones) {
    rows.push([r.practica ? "Cancelados en Práctica" : "Cancelados en el día", r.cancelaciones.filter(c => c.registrada_en && (r.practica || dayOf(c.registrada_en) === r.dia)).length]);
    rows.push(["Solicitudes de cancelación por revisar", r.cancelaciones.filter(needsDecision).length]);
    rows.push(["Cancelaciones por resolver", r.cancelaciones.filter(c => c.registrada_en && !c.resolucion).length]);
  }
  if (r.lista) {
    const p = listStats(r);
    rows.push(["Lista: esperados", p.total], ["Lista: ya escaneados", p.scanned], ["Lista: ya cerrados", p.closed], ["Lista: abiertos", p.open], ["Lista: sin escanear", p.missing.length]);
  }
  return rows.map(([a, b]) => [a, b === null ? "Sin dato" : b]);
}
function steps(r) {
  const used = new Set([...r.picks, ...r.anteriores].flatMap(p => p.etapas));
  return r.etapas.filter(e => used.has(e.id));
}
function sheets(r) {
  const D = Excel.date, st = steps(r), names = Object.fromEntries(r.etapas.map(e => [e.id, e.estado]));
  const pickRows = list => [["Folio", "Día", "Estado", "¿Cerrado?", "Minutos entre etapas", ...st.flatMap(e => [e.nombre, e.nombre + " cuenta", e.nombre + " teléfono", e.nombre + " subida", e.nombre + " revisar hora", e.nombre + " origen", e.nombre + " motivo de captura"])],
    ...list.map(p => {
      const a = p.lecturas[p.etapas[0]], f = p.lecturas[finalOf(p)];
      const min = a && f && p.etapas.length > 1 && !a.dudosa && !f.dudosa && !a.manual && !f.manual ? (Date.parse(f.telefono) - Date.parse(a.telefono)) / 60000 : -1;
      return [p.folio, r.practica ? "Práctica" : p.dia, names[stateOf(p)] || stateOf(p), isDone(p) ? "Sí" : "No", min >= 0 ? Math.round(min * 10) / 10 : null,
        ...st.flatMap(e => { const x = p.lecturas[e.id]; return x ? [D(x.t), x.quien, x.manual ? "No aplica: captura manual" : D(x.telefono), D(x.recibida), x.dudosa ? "Sí" : "No", x.manual ? "Registro manual" : "Escaneo", x.motivo_manual || null] : [p.etapas.includes(e.id) ? null : "No aplica", null, null, null, null, null, null]; })];
    })];
  const w = [22, 13, 30, 12, 22, ...st.flatMap(() => [21, 20, 28, 21, 24, 22, 55])];
  return [
    { name: "Resumen", widths: [36, 24], rows: [["Dato", "Valor"], ["Reporte", title(r)], ["Generado", D(r.generado)], ["Guardado", r.guardado ? D(r.guardado) : "No guardado"], ...summary(r)] },
    { name: "Picks", widths: w, rows: pickRows(r.picks) },
    { name: "De otros días", widths: w, rows: pickRows(r.anteriores) },
    { name: "Personas", widths: [22, 18, 14, 21, 21], rows: [["Persona", "Etapa", "Lecturas", "Primera", "Última"], ...r.personas.map(p => [p.clave, p.etapa, n(p.lecturas), D(p.primera), D(p.ultima)])] },
    { name: "Cambios", widths: [14, 21, 22, 18, 16, 16, 50], rows: [["Tipo", "Hora", "Folio", "Etapa", "Escaneó", "Hizo el cambio", "Motivo"], ...r.cambios.map(c => [c.tipo, D(c.t), c.folio, c.etapa, c.escaneo, c.corrigio, c.motivo])] },
    { name: "Por revisar", widths: [22, 18, 16, 21, 14, 50], rows: [["Folio", "Etapa", "Escaneó", "Hora del teléfono", "Revisar hora", "Situación"], ...r.revisar.map(c => [c.folio, c.etapa, c.quien, D(c.t), c.dudosa ? "Sí" : "No", c.mensaje])] },
    { name: "Gráficos", widths: [32, 36, 16], rows: chartRows(r) },
    ...(r.lista ? [{ name: "Lista esperada", widths: [28, 32, 16], rows: [["Folio", "Estado al generar reporte", "Día de apertura"], ...listRows(r)] }] : []),
    ...(r.cancelaciones?.length ? [{ name: "Cancelaciones", widths: [23, 27, 21, 16, 40, 28, 21, 16, 40, 21, 16], rows: [
      ["Folio", "Última etapa", "Solicitada", "Solicitó", "Motivo de solicitud", "Estado", "Revisada", "Revisó",
        "Motivo de revisión", "Resuelta", "Resolvió"], ...cancellationRows(r, D)
    ] }] : []),
    { name: "Explicación", widths: [16, 36, 110], rows: [["Hoja", "Dato", "Qué significa"], ...HELP] }
  ];
}
function download(r) {
  const a = document.createElement("a"), url = URL.createObjectURL(Excel.build(sheets(r)));
  a.href = url; a.download = "surtido-" + (r.practica ? "practica-" : "") + r.dia + ".xlsx"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
return { finalOf, isDone, closedOn, dayOf, boardPicks, stateOf, pace, waited, charts, listStats, listRows,
  cancelledFolios, needsDecision, cancellationStage, cancellationStatus, cancellationRows, chartRows, validBackup, summary, sheets, download, title };
})();
