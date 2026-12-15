// Suno Downloader — content script
// Inyecta un botón "Descargar" con menú de formatos (M4A original / MP3 320 kbps)
// en la barra de acciones de las páginas /song/<uuid>.

(() => {
  "use strict";

  const BTN_ID = "suno-dl-btn";
  const WRAP_ID = "suno-dl-wrap";
  const MENU_ID = "suno-dl-menu";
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
  // Iconos
  // ------------------------------------------------------------------

  function svgEl(d, extra) {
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
    if (extra) svg.setAttribute("class", extra);
    for (const pathD of d) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", pathD);
      svg.appendChild(p);
    }
    return svg;
  }

  // ------------------------------------------------------------------
  // UI
  // ------------------------------------------------------------------

  function makeWrap() {
    const wrap = document.createElement("div");
    wrap.id = WRAP_ID;
    wrap.className = "suno-dl-wrap";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = BTN_ID;
    btn.className = "suno-dl-btn";
    btn.dataset.state = "idle";
    btn.title = "Descargar canción";
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");

    const label = document.createElement("span");
    label.className = "suno-dl-label";
    label.textContent = "Descargar";

    btn.appendChild(svgEl(["M12 3v12", "m7 10 5 5 5-5", "M5 21h14"]));
    btn.appendChild(label);
    btn.appendChild(svgEl(["m6 9 6 6 6-6"], "suno-dl-caret"));
    btn.addEventListener("click", onMainClick);

    const menu = document.createElement("div");
    menu.id = MENU_ID;
    menu.className = "suno-dl-menu";
    menu.setAttribute("role", "menu");
    menu.hidden = true;

    const items = [
      {
        fmt: "m4a",
        title: "Original (.m4a)",
        sub: "Opus 48 kHz · sin recodificar"
      },
      {
        fmt: "mp3",
        title: "MP3 320 kbps",
        sub: "Convierte el audio (tarda unos segundos)"
      }
    ];

    for (const it of items) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "suno-dl-item";
      item.dataset.fmt = it.fmt;
      item.setAttribute("role", "menuitem");

      const t = document.createElement("span");
      t.className = "suno-dl-item-title";
      t.textContent = it.title;
      const s = document.createElement("span");
      s.className = "suno-dl-item-sub";
      s.textContent = it.sub;

      item.appendChild(t);
      item.appendChild(s);
      item.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const fmt = item.dataset.fmt;
        closeMenu();
        startDownload(fmt);
      });
      menu.appendChild(item);
    }

    wrap.appendChild(btn);
    wrap.appendChild(menu);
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
    if (btn) btn.title = "Descargar canción";
  }

  function closeMenu() {
    const menu = document.getElementById(MENU_ID);
    if (menu) menu.hidden = true;
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  function toggleMenu() {
    const menu = document.getElementById(MENU_ID);
    if (!menu) return;
    const open = menu.hidden;
    menu.hidden = !open;
    const btn = document.getElementById(BTN_ID);
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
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
      if (existing.dataset.songId !== songId) {
        existing.dataset.songId = songId;
        closeMenu();
      }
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

  // Cerrar el menú al clickear afuera o con Escape
  document.addEventListener(
    "click",
    (ev) => {
      const wrap = document.getElementById(WRAP_ID);
      if (wrap && !wrap.contains(ev.target)) closeMenu();
    },
    true
  );
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeMenu();
  });

  // ------------------------------------------------------------------
  // Click → elegir formato → pedir descarga al background
  // ------------------------------------------------------------------

  function onMainClick(ev) {
    ev.preventDefault();
    if (busy) return;
    toggleMenu();
  }

  function startDownload(format) {
    if (busy) return;

    const songId = getSongId();
    if (!songId) return;

    // Nombre base: "Artista - Título"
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
    let baseFilename = clean((artist ? artist + " - " : "") + (title || "suno-" + songId));
    baseFilename = baseFilename.slice(0, 120) || "suno-" + songId;

    busy = true;
    clearTimeout(resetTimer);
    closeMenu();
    setState("working");
    setLabel(format === "mp3" ? "Preparando MP3…" : "Conectando…");

    try {
      chrome.runtime.sendMessage({ type: "SUNO_DL_START", songId, baseFilename, format }, (resp) => {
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
      if (data.stage === "encode") {
        setLabel("Convirtiendo a MP3… " + data.percent + "%");
      } else if (data.stage === "decode") {
        setLabel("Decodificando…");
      } else {
        setLabel("Descargando… " + data.done + "/" + data.total);
      }
    } else if (data.state === "done") {
      busy = false;
      setState("done");
      setLabel(data.format === "mp3" ? "¡MP3 descargado!" : "¡Descargado!");
      clearTimeout(resetTimer);
      resetTimer = setTimeout(resetButton, 4000);
    } else if (data.state === "error") {
      finishError(data.message || "Error al descargar");
    }
  });
})();
