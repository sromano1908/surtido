"use strict";
// La ayuda está disponible antes de entrar, también sin beforeinstallprompt.
(() => {
  const $ = id => document.getElementById(id);
  const buttons = document.querySelectorAll("[data-install]");
  const display = matchMedia("(display-mode: standalone)");
  let prompt = null, completed = false, busy = false;
  const installed = () => completed || display.matches || navigator.standalone === true;
  function render(message = "") {
    const ready = installed();
    buttons.forEach(b => { b.textContent = ready ? "Instalación" : "Instalar app"; });
    $("installNative").hidden = ready || !prompt;
    $("installNative").disabled = busy;
    $("installHelp").hidden = ready;
    $("installStatus").textContent = ready ? "La app ya está instalada en este equipo."
      : message || (prompt ? "Este navegador permite instalarla. Toca el botón para continuar."
        : "Puedes instalarla desde el menú del navegador siguiendo estos pasos.");
  }
  buttons.forEach(b => { b.onclick = () => { render(); $("installDialog").showModal(); }; });
  $("installClose").onclick = () => $("installDialog").close();
  $("installNative").onclick = async () => {
    if (!prompt || busy) return;
    const event = prompt; prompt = null; busy = true;
    render();
    try {
      await event.prompt();
      const choice = await event.userChoice;
      render(choice.outcome === "accepted" ? "Solicitud enviada al navegador. Cuando termine, abre el icono Surtido."
        : "Puedes volver a intentarlo desde el menú del navegador.");
    } catch { render("No se pudo abrir el aviso. Usa los pasos del menú del navegador."); }
    finally { busy = false; $("installNative").disabled = false; }
  };
  addEventListener("beforeinstallprompt", event => { event.preventDefault(); prompt = event; render(); });
  addEventListener("appinstalled", () => { completed = true; prompt = null; render(); });
  display.addEventListener?.("change", () => render());
  render();
})();
