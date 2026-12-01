"use strict";
// Crea archivos .xlsx en el teléfono o la computadora, sin enviar datos a otro servicio.
// Los textos se guardan como texto, nunca como fórmulas.
window.Excel = (() => {
const TZ = "America/Mexico_City", enc = new TextEncoder();
const esc = v => String(v).replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const col = n => { let s = ""; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
// Fecha de Excel, con la hora de México.
const serial = iso => Date.parse(new Date(iso).toLocaleString("sv-SE", { timeZone: TZ }).replace(" ", "T") + "Z") / 86400000 + 25569;
const date = iso => iso ? { fecha: iso } : null;

function cell(v, r, c, head) {
  if (v === null || v === undefined || v === "") return "";
  const ref = ' r="' + col(c) + (r + 1) + '"';
  if (v && v.fecha) return "<c" + ref + ' s="2"><v>' + serial(v.fecha) + "</v></c>";
  if (typeof v === "number" && Number.isFinite(v)) return "<c" + ref + "><v>" + v + "</v></c>";
  return "<c" + ref + (head ? ' s="1"' : "") + ' t="inlineStr"><is><t xml:space="preserve">' + esc(v) + "</t></is></c>";
}
function sheet(s) {
  const width = s.rows[0].length, last = col(width - 1) + s.rows.length;
  const cols = s.rows[0].map((h, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + (s.widths && s.widths[i] || Math.max(12, String(h).length + 3)) + '" customWidth="1"/>').join("");
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + "<cols>" + cols + "</cols><sheetData>"
    + s.rows.map((row, r) => '<row r="' + (r + 1) + '">' + row.map((v, c) => cell(v, r, c, r === 0)).join("") + "</row>").join("")
    + "</sheetData>" + (s.rows.length > 1 ? '<autoFilter ref="A1:' + last + '"/>' : "") + "</worksheet>";
}

const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc(b) { let c = 0xFFFFFFFF; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zip(files) {
  const parts = [], dir = []; let at = 0, dirSize = 0;
  const pack = (size, fill) => { const b = new Uint8Array(size); fill(new DataView(b.buffer)); return b; };
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), sum = crc(d), start = at;
    const common = (v, o) => {
      v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 4, 0, true); v.setUint16(o + 6, 0, true); v.setUint16(o + 8, 0x21, true);
      v.setUint32(o + 10, sum, true); v.setUint32(o + 14, d.length, true); v.setUint32(o + 18, d.length, true); v.setUint16(o + 22, n.length, true);
    };
    parts.push(pack(30, v => { v.setUint32(0, 0x04034B50, true); common(v, 4); }), n, d);
    at += 30 + n.length + d.length;
    dir.push(pack(46, v => { v.setUint32(0, 0x02014B50, true); v.setUint16(4, 20, true); common(v, 6); v.setUint32(42, start, true); }), n);
    dirSize += 46 + n.length;
  }
  const end = pack(22, v => {
    v.setUint32(0, 0x06054B50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true);
    v.setUint32(12, dirSize, true); v.setUint32(16, at, true);
  });
  return new Blob([...parts, ...dir, end], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
// sheets: [{ name, rows, widths }]. La primera fila de cada hoja es el encabezado.
function build(sheets) {
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', P = "http://schemas.openxmlformats.org/package/2006/";
  const M = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", O = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const T = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
  // Excel necesita este nombre interno para reconocer los filtros.
  const names = sheets.map((s, i) => s.rows.length > 1 ? '<definedName name="_xlnm._FilterDatabase" localSheetId="' + i + '" hidden="1">\'' + esc(s.name) + "'!$A$1:$" + col(s.rows[0].length - 1) + "$" + s.rows.length + "</definedName>" : "").join("");
  return zip([
    ["[Content_Types].xml", X + '<Types xmlns="' + P + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + T + 'sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="' + T + 'styles+xml"/>'
      + sheets.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + T + 'worksheet+xml"/>').join("") + "</Types>"],
    ["_rels/.rels", X + '<Relationships xmlns="' + P + 'relationships"><Relationship Id="rId1" Type="' + O + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", X + '<workbook xmlns="' + M + '" xmlns:r="' + O + '"><sheets>'
      + sheets.map((s, i) => '<sheet name="' + esc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</sheets>" + (names ? "<definedNames>" + names + "</definedNames>" : "") + "</workbook>"],
    ["xl/_rels/workbook.xml.rels", X + '<Relationships xmlns="' + P + 'relationships">'
      + sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + O + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("")
      + '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + O + '/styles" Target="styles.xml"/></Relationships>'],
    ["xl/styles.xml", X + '<styleSheet xmlns="' + M + '"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy hh:mm:ss"/></numFmts>'
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>'
      + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0A5A69"/></patternFill></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>'],
    ...sheets.map((s, i) => ["xl/worksheets/sheet" + (i + 1) + ".xml", sheet(s)])
  ]);
}
return { build, date };
})();
