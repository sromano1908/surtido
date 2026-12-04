"use strict";
// Sólo interpreta la columna y cruza la lista con lecturas. Nunca crea un escaneo.
window.Listas = (() => {
  const canon = value => String(value || "").normalize("NFKC").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const valid = value => value.length <= 80 && /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*-[0-9]+$/.test(value);
  function parse(text) {
    const values = new Set(), invalid = []; let repeated = 0;
    const lines = String(text || "").split(/\r\n|\r|\n/);
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim(); if (!raw) continue;
      const code = canon(raw);
      // Una tabla con varias columnas puede parecer un folio: se rechaza completa.
      if (/\s|,|;/.test(raw) || raw.length > 120 || !valid(code)) { invalid.push(i + 1); continue; }
      if (values.has(code)) repeated++; else values.add(code);
    }
    return { folios: [...values], invalid, repeated, tooMany: values.size > 20000 };
  }
  function merge(board) {
    return [...new Map([...(board.picks || []), ...(board.cierres_dia || []), ...(board.lista_picks || [])].map(p => [p.folio, p])).values()];
  }
  function stats(list, picks, cancelled = new Set()) {
    const byCode = new Map(picks.map(p => [p.folio, p]));
    const codes = (list?.folios || []).filter(code => !cancelled.has(code));
    const scanned = codes.filter(code => { const p = byCode.get(code); return p && Object.keys(p.lecturas).length; });
    const closed = scanned.filter(code => { const p = byCode.get(code); return !!p.lecturas[p.etapas[p.etapas.length - 1]]; });
    const scannedCodes = new Set(scanned);
    return { total: codes.length, scanned: scanned.length, closed: closed.length,
      open: scanned.length - closed.length, missing: codes.filter(code => !scannedCodes.has(code)) };
  }
  function pendingAlmacen(list, picks, cancelled = new Set()) {
    const byCode = new Map(picks.map(p => [p.folio, p]));
    return (list?.folios || []).filter(code => !cancelled.has(code) && !byCode.get(code)?.lecturas.almacen);
  }
  function validManualReply(request, response) {
    if (!Array.isArray(response) || response.length !== request.length) return false;
    const received = new Map(response.map(x => [x.id, x]));
    return received.size === request.length && request.every(x => {
      const r = received.get(x.id);
      return r && r.folio === x.folio && ["aplicada", "duplicada", "anulada"].includes(r.estado);
    });
  }
  return { parse, merge, stats, pendingAlmacen, validManualReply };
})();
