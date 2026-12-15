// Suno Downloader — content script
// Inyecta un botón "Descargar" en la barra de acciones de las páginas /song/<uuid>.

(() => {
  "use strict";

  const BTN_ID = "suno-dl-btn";
  const WRAP_ID = "suno-dl-wrap";
  const SONG_RE = /^\/song\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i;
  const SVG_NS = "http://www.w3.org/2000/svg";

  let busy = false;
  let resetTimer = 0;
  let toastTimer = 0;

  const getSongId = () => {
    const m = location.pathname.match(SONG_RE);
    return m ? m[1].toLowerCase() : null;
  };

  // ------------------------------------------------------------------
  // UI
  // ------------------------------------------------------------------

  function svgIcon() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const p1 = document.createElementNS(SVG_NS, "path");
    p1.setAttribute("d", "M12 3v12");
    const p2 = document.createElementNS(SVG_NS, "path");
    p2.setAttribute("d", "m7 10 5 5 5-5");
    const p3 = document.createElementNS(SVG_NS, "path");
    p3.setAttribute("d", "M5 21h14");

    svg.appendChild(p1);
    svg.appendChild(p2);
    svg.appendChild(p3);
    return svg;
  }

  function makeWrap() {
    const wrap = document.createElement("div");
    wrap.id = WRAP_ID;
    wrap.className = "suno-dl-wrap";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = BTN_ID;
    btn.className = "suno-dl-btn";
    btn.dataset.state = "idle";
    btn.title = "Descargar canción (audio completo)";

    const label = document.createElement("span");
    label.className = "suno-dl-label";
    label.textContent = "Descargar";

    btn.appendChild(svgIcon());
    btn.appendChild(label);
    btn.addEventListener("click", onClick);
    wrap.appendChild(btn);
    return wrap;
  }

  function setLabel(text) {
    const el = document.querySelector("#" + BTN_ID + " .suno-dl-label");
    if (el) el.textContent = text;
  }

  function setState(state) {
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.dataset.state = state;
  }

  function resetButton() {
    if (busy) return;
    setState("idle");
    setLabel("Descargar");
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.title = "Descargar canción (audio completo)";
  }

  function toast(text) {
    let el = document.getElementById("suno-dl-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "suno-dl-toast";
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 6000);
  }

  // ------------------------------------------------------------------
  // Inyección del botón (tolera navegación SPA y re-renders de React)
  // ------------------------------------------------------------------

  function ensureButton() {
    const songId = getSongId();
    if (!songId) return;

    const existing = document.getElementById(WRAP_ID);
    if (existing && existing.isConnected) {
      if (existing.dataset.songId !== songId) existing.dataset.songId = songId;
      return;
    }

    const bar = document.querySelector('[data-testid="song-page-action-bar"]');
    const wrap = makeWrap();
    wrap.dataset.songId = songId;

    if (bar) {
      bar.appendChild(wrap);
    } else {
      wrap.classList.add("suno-dl-floating");
      if (document.body) document.body.appendChild(wrap);
    }
  }

  let scheduled = false;
  function scheduleCheck() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      ensureButton();
    }, 120);
  }

  const startObserver = () => {
    try {
      new MutationObserver(scheduleCheck).observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    } catch (e) {}
    setInterval(ensureButton, 900);
    ensureButton();
  };

  if (document.documentElement) startObserver();
  else window.addEventListener("DOMContentLoaded", startObserver, { once: true });

  // ------------------------------------------------------------------
  // Click → pedir descarga al background
  // ------------------------------------------------------------------

  function onClick(ev) {
    ev.preventDefault();
    if (busy) return;

    const songId = getSongId();
    if (!songId) return;

    // Nombre de archivo: "Artista - Título.m4a"
    let title = "";
    let artist = "";
    const m = (document.title || "").match(/^(.*?)\s+by\s+(.*?)\s*\|\s*Suno\s*$/i);
    if (m) {
      title = m[1].trim();
      artist = m[2].trim();
    }
    if (!title) {
      const h1 = document.querySelector("h1");
      if (h1) title = (h1.textContent || "").trim();
    }

    const clean = (s) =>
      (s || "")
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    let base = clean((artist ? artist + " - " : "") + (title || "suno-" + songId));
    base = base.slice(0, 120) || "suno-" + songId;
    const filename = base + ".m4a";

    busy = true;
    clearTimeout(resetTimer);
    setState("working");
    setLabel("Conectando…");

    try {
      chrome.runtime.sendMessage({ type: "SUNO_DL_START", songId, filename }, (resp) => {
        const err = chrome.runtime.lastError;
        if (err) {
          finishError(err.message || "Error de la extensión");
          return;
        }
        if (!resp || !resp.ok) {
          finishError((resp && resp.error) || "No se pudo iniciar la descarga");
        }
      });
    } catch (e) {
      finishError(String((e && e.message) || e));
    }
  }

  function finishError(message) {
    busy = false;
    setState("error");
    setLabel("Error");
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.title = message;
    console.warn("[Suno Downloader]", message);
    toast(message);
    clearTimeout(resetTimer);
    resetTimer = setTimeout(resetButton, 8000);
  }

  // ------------------------------------------------------------------
  // Eventos de progreso emitidos desde el MAIN world
  // ------------------------------------------------------------------

  window.addEventListener("suno-dl:progress", (ev) => {
    let data;
    try {
      data = JSON.parse(ev.detail);
    } catch (e) {
      return;
    }
    if (!data || data.songId !== getSongId()) return;

    if (data.state === "progress") {
      setLabel("Descargando… " + data.done + "/" + data.total);
    } else if (data.state === "done") {
      busy = false;
      setState("done");
      setLabel("¡Descargado!");
      clearTimeout(resetTimer);
      resetTimer = setTimeout(resetButton, 4000);
    } else if (data.state === "error") {
      finishError(data.message || "Error al descargar");
    }
  });
})();
