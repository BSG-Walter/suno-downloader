// Suno Downloader — service worker (MV3)
//
// El audio lo entrega el service worker de Suno (/_sw-mango/*) y solo intercepta
// los fetch hechos desde el contexto de la página. Por eso la descarga se ejecuta
// en el MAIN world de la pestaña con chrome.scripting.executeScript.

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "SUNO_DL_START") return;

  const tabId = sender.tab && sender.tab.id;
  if (typeof tabId !== "number") {
    sendResponse({ ok: false, error: "No hay pestaña activa" });
    return;
  }

  chrome.scripting
    .executeScript({
      target: { tabId },
      world: "MAIN",
      func: sunoMainWorldDownload,
      args: [String(msg.songId || ""), String(msg.filename || "")]
    })
    .then(() => sendResponse({ ok: true }))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));

  return true; // respuesta asíncrona
});

// Esta función se serializa y se ejecuta en el MAIN world de la página.
// Tiene que ser 100% autocontenida (no puede referenciar nada de fuera de su cuerpo).
async function sunoMainWorldDownload(songId, filename) {
  const emit = (state, extra) => {
    try {
      window.dispatchEvent(
        new CustomEvent("suno-dl:progress", {
          detail: JSON.stringify(Object.assign({ state, songId }, extra || {}))
        })
      );
    } catch (e) {
      /* sin UI disponible */
    }
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (message) => {
    emit("error", { message });
    throw new Error(message);
  };

  // ------------------------------------------------------------------
  // 1) Localizar la URL del media original (CDN cifrado que descifra el SW)
  // ------------------------------------------------------------------

  // 1a) El propio reproductor ya pidió /_sw-mango/... con el parámetro src
  const fromPerf = () => {
    try {
      const entries = performance.getEntriesByType("resource");
      for (const e of entries) {
        const name = e && e.name;
        if (typeof name === "string" && name.indexOf("/_sw-mango/") !== -1 && name.indexOf(songId) !== -1) {
          const u = new URL(name, location.origin);
          const s = u.searchParams.get("src");
          if (s) return { src: s, contentType: u.searchParams.get("contentType") || "clip" };
        }
      }
    } catch (e) {}
    return null;
  };

  // 1b) Los datos embebidos de la canción (RSC / HTML)
  const esc = songId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const scan = (text) => {
    if (!text) return null;
    const m1 = text.match(new RegExp("https?:\\/\\/[^\"'\\s\\\\]+\\/clip\\/" + esc + "\\.[A-Za-z0-9]+"));
    if (m1) return m1[0];
    const m2 = text.match(new RegExp("https?:\\/\\/[^\"'\\s\\\\]+" + esc + "\\.(?:m4a|mp3|wav|ogg)"));
    return m2 ? m2[0] : null;
  };

  let found = fromPerf();
  if (!found) {
    const s = scan(document.documentElement.innerHTML);
    if (s) found = { src: s, contentType: "clip" };
  }
  if (!found) {
    try {
      const html = await (await fetch(location.href, { cache: "no-store" })).text();
      const s = scan(html);
      if (s) found = { src: s, contentType: "clip" };
    } catch (e) {}
  }
  if (!found) {
    await sleep(1200);
    found = fromPerf();
  }
  if (!found) fail("No se encontró la URL del audio de esta canción.");

  // ------------------------------------------------------------------
  // 2) Esperar a que el service worker de Suno esté listo
  // ------------------------------------------------------------------
  if (navigator.serviceWorker && navigator.serviceWorker.ready) {
    await Promise.race([
      navigator.serviceWorker.ready.catch(() => {}),
      sleep(3000)
    ]);
  }

  // ------------------------------------------------------------------
  // 3) Pedir el manifest SIN el parámetro muffleAfter (audio completo)
  // ------------------------------------------------------------------
  const q =
    "contentId=" + encodeURIComponent(songId) +
    "&src=" + encodeURIComponent(found.src) +
    "&contentType=" + encodeURIComponent(found.contentType);

  let manResp;
  try {
    manResp = await fetch("/_sw-mango/manifest.m3u8?" + q, { cache: "no-store" });
  } catch (e) {
    fail("No se pudo contactar al service worker de Suno: " + ((e && e.message) || e));
  }

  const manCt = String(manResp.headers.get("content-type") || "").toLowerCase();
  const manText = await manResp.text();
  if (!manResp.ok || manCt.indexOf("mpegurl") === -1 || manText.indexOf("#EXTM3U") !== 0) {
    fail("El service worker de Suno no respondió. Recargá la página o reproducí la canción una vez y reintentá.");
  }

  // ------------------------------------------------------------------
  // 4) Descargar init + segmentos (con concurrencia limitada)
  // ------------------------------------------------------------------
  const mapMatch = manText.match(/#EXT-X-MAP:URI="([^"]+)"/);
  const segUris = manText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l.charAt(0) !== "#");
  if (!segUris.length) fail("El manifest de audio vino vacío.");

  const uris = [];
  if (mapMatch) uris.push(mapMatch[1]);
  for (const s of segUris) uris.push(s);

  const base = location.origin + "/_sw-mango/";
  const abs = (u) => (/^https?:/i.test(u) ? u : new URL(u, base).toString());

  const total = uris.length;
  const parts = new Array(total);
  let done = 0;
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const i = cursor++;
      if (i >= total) return;
      const resp = await fetch(abs(uris[i]), { cache: "no-store" });
      if (!resp.ok) throw new Error("HTTP " + resp.status + " en la parte " + i);
      parts[i] = new Uint8Array(await resp.arrayBuffer());
      done += 1;
      emit("progress", { done, total });
    }
  };

  const CONC = 4;
  const results = await Promise.allSettled(Array.from({ length: CONC }, () => worker()));
  const failed = results.find((r) => r && r.status === "rejected");
  if (failed) {
    fail("Falló la descarga del audio: " + ((failed.reason && failed.reason.message) || failed.reason));
  }

  // ------------------------------------------------------------------
  // 5) Ensamblar el MP4 fragmentado y disparar la descarga
  // ------------------------------------------------------------------
  const blob = new Blob(parts, { type: "audio/mp4" });
  if (!blob.size || blob.size < 1024) fail("El archivo descargado parece incompleto.");

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || songId + ".m4a";
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);

  emit("done", { bytes: blob.size, parts: total });
}
