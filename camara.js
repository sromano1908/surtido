"use strict";
// Lectura con la cámara mediante el lector de códigos de Chrome. No graba ni envía imágenes.
window.Camara = (() => {
const WANTED = ["code_128", "code_39", "qr_code"];
let stream = null, run = 0;

async function start(video, isValid, onCode) {
  stop(video);
  const mine = ++run;
  if (!navigator.mediaDevices || !("BarcodeDetector" in window)) throw new Error("sin-soporte");
  const ok = await BarcodeDetector.getSupportedFormats(), formats = WANTED.filter(f => ok.includes(f));
  if (mine !== run) return null;
  if (!formats.length) throw new Error("sin-soporte");
  const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } } });
  if (mine !== run) { s.getTracks().forEach(t => t.stop()); return null; } // Se cerró mientras pedía permiso.
  stream = s; video.srcObject = s; await video.play();
  if (mine !== run) return null;
  loop(video, new BarcodeDetector({ formats }), mine, isValid, onCode);
  const track = s.getVideoTracks()[0], cap = track.getCapabilities ? track.getCapabilities() : {};
  return { torch: cap.torch ? on => track.applyConstraints({ advanced: [{ torch: on }] }) : null };
}
async function loop(video, detector, mine, isValid, onCode) {
  let prev = "", blocked = "", lastSeen = 0;
  while (mine === run) {
    try {
      const codes = [...new Set((await detector.detect(video)).map(x => x.rawValue).filter(isValid))];
      if (mine !== run) return;
      const now = Date.now(), code = codes.length === 1 ? codes[0] : "";
      if (codes.includes(blocked)) lastSeen = now;
      else if (blocked && now - lastSeen > 1200) blocked = ""; // Para repetir un código, primero hay que quitarlo de la imagen.
      if (codes.length > 1) onCode(null); // Con varios picks a la vista, no adivina cuál es.
      else if (code && code === prev && code !== blocked) { blocked = code; lastSeen = now; onCode(code); } // Debe leerlo dos veces seguidas.
      prev = code;
    } catch { /* A veces la imagen no está lista. Vuelve a intentarlo. */ }
    await new Promise(r => setTimeout(r, 140));
  }
}
function stop(video) {
  run++;
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; video.srcObject = null;
}
return { start, stop };
})();
