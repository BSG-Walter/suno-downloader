// Suno Downloader — service worker (MV3)
//
// El audio lo entrega el service worker de Suno (/_sw-mango/*) y solo intercepta
// los fetch hechos desde el contexto de la página. Por eso la descarga (y la
// conversión a MP3) se ejecuta en el MAIN world de la pestaña con
// chrome.scripting.executeScript.

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "SUNO_DL_START") return;

  const tabId = sender.tab && sender.tab.id;
  if (typeof tabId !== "number") {
    sendResponse({ ok: false, error: "No hay pestaña activa" });
    return;
  }

  const format = msg.format === "mp3" ? "mp3" : "m4a";

  chrome.scripting
    .executeScript({
      target: { tabId },
      world: "MAIN",
      func: sunoMainWorldDownload,
      args: [
        String(msg.songId || ""),
        String(msg.baseFilename || ""),
        format,
        chrome.runtime.getURL("lib/lamejs.iife.js")
      ]
    })
    .then(() => sendResponse({ ok: true }))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));

  return true; // respuesta asíncrona
});

// Esta función se serializa y se ejecuta en el MAIN world de la página.
// Tiene que ser 100% autocontenida (no puede referenciar nada de fuera de su cuerpo).
async function sunoMainWorldDownload(songId, baseFilename, format, lameUrl) {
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

  const triggerDownload = (blob, name) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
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

  const absBase = location.origin + "/_sw-mango/";
  const abs = (u) => (/^https?:/i.test(u) ? u : new URL(u, absBase).toString());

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
      emit("progress", { stage: "download", done, total });
    }
  };

  const CONC = 4;
  const results = await Promise.allSettled(Array.from({ length: CONC }, () => worker()));
  const failed = results.find((r) => r && r.status === "rejected");
  if (failed) {
    fail("Falló la descarga del audio: " + ((failed.reason && failed.reason.message) || failed.reason));
  }

  const outBase = baseFilename || songId;

  // ------------------------------------------------------------------
  // 5) Formato original: MP4 fragmentado con Opus → .m4a
  // ------------------------------------------------------------------
  if (format !== "mp3") {
    const blob = new Blob(parts, { type: "audio/mp4" });
    if (!blob.size || blob.size < 1024) fail("El archivo descargado parece incompleto.");
    triggerDownload(blob, outBase + ".m4a");
    emit("done", { bytes: blob.size, format: "m4a" });
    return;
  }

  // ------------------------------------------------------------------
  // 5bis) MP3: decodificar con Web Audio y codificar con lamejs (320 kbps)
  // ------------------------------------------------------------------

  // 5b-1) Decodificar MP4/Opus → PCM
  emit("progress", { stage: "decode", percent: 0 });
  const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AC) fail("Este navegador no soporta decodificación de audio (OfflineAudioContext).");

  let audioBuf;
  try {
    const mp4Blob = new Blob(parts, { type: "audio/mp4" });
    const ctx = new AC(1, 1, 48000);
    audioBuf = await ctx.decodeAudioData(await mp4Blob.arrayBuffer());
  } catch (e) {
    fail("No se pudo decodificar el audio para convertirlo a MP3: " + ((e && e.message) || e));
  }

  // 5b-2) Cargar lamejs en el MAIN world (web_accessible_resource)
  let LJ = window.lamejs;
  if (!LJ || !LJ.Mp3Encoder) {
    try {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = lameUrl;
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error("script load error"));
        (document.head || document.documentElement).appendChild(s);
      });
    } catch (e) {
      fail("No se pudo cargar el codificador MP3 (lamejs).");
    }
    LJ = window.lamejs;
  }
  if (!LJ || !LJ.Mp3Encoder) fail("El codificador MP3 no quedó disponible.");

  // 5b-3) Codificar a MP3 320 kbps
  const channels = Math.max(1, Math.min(2, audioBuf.numberOfChannels));
  const sampleRate = audioBuf.sampleRate || 48000;
  const left = audioBuf.getChannelData(0);
  const right = channels > 1 ? audioBuf.getChannelData(1) : null;
  const len = audioBuf.length;
  const blockSize = 1152;
  const l16 = new Int16Array(blockSize);
  const r16 = right ? new Int16Array(blockSize) : null;

  let encoder;
  try {
    encoder = new LJ.Mp3Encoder(channels, sampleRate, 320);
  } catch (e) {
    fail("No se pudo inicializar el codificador MP3: " + ((e && e.message) || e));
  }

  const mp3Parts = [];
  let lastPct = 0;
  emit("progress", { stage: "encode", percent: 0 });

  try {
    for (let i = 0; i < len; i += blockSize) {
      const n = Math.min(blockSize, len - i);
      for (let k = 0; k < n; k++) {
        let v = left[i + k];
        v = v < -1 ? -1 : v > 1 ? 1 : v;
        l16[k] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (right) {
          let w = right[i + k];
          w = w < -1 ? -1 : w > 1 ? 1 : w;
          r16[k] = w < 0 ? w * 0x8000 : w * 0x7fff;
        }
      }
      const chunk = right
        ? encoder.encodeBuffer(l16.subarray(0, n), r16.subarray(0, n))
        : encoder.encodeBuffer(l16.subarray(0, n));
      if (chunk.length) mp3Parts.push(chunk);

      const pct = Math.min(99, Math.floor(((i + n) / len) * 100));
      if (pct !== lastPct) {
        lastPct = pct;
        emit("progress", { stage: "encode", percent: pct });
      }
    }
    const tail = encoder.flush();
    if (tail.length) mp3Parts.push(tail);
  } catch (e) {
    fail("Falló la conversión a MP3: " + ((e && e.message) || e));
  }

  const mp3Blob = new Blob(mp3Parts, { type: "audio/mpeg" });
  if (!mp3Blob.size) fail("El MP3 generado quedó vacío.");
  triggerDownload(mp3Blob, outBase + ".mp3");
  emit("done", { bytes: mp3Blob.size, format: "mp3" });
}
