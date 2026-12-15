# Suno Downloader (Chrome, MV3)

Extensión no oficial para Chrome que agrega un botón **Descargar** en las páginas
de canciones de Suno (`https://suno.com/song/<uuid>`), con dos formatos:

- **Original (.m4a)** — el audio completo tal cual lo sirve Suno (MP4/Opus 48 kHz),
  sin el filtro "muffled" que aplica la versión de invitado.
- **MP3 320 kbps** — convierte el audio en el navegador (Web Audio + lamejs) y lo
  entrega como `.mp3` 48 kHz estéreo.

## Instalación (modo desarrollador)

1. Abrir `chrome://extensions` en Chrome.
2. Activar **Modo de desarrollador** (interruptor arriba a la derecha).
3. Click en **Cargar descomprimida**.
4. Elegir esta carpeta (`suno-downloader`).

> Nota: el navegador integrado de OpenCode no permite cargar extensiones; usar
> Chrome normal (u otro Chromium: Edge, Brave, etc.).

## Uso

1. Abrir cualquier canción en `https://suno.com/song/<uuid>`.
2. Aparece el botón **Descargar ▾** en la barra de acciones, junto a
   Play / Share / ⋯ (si la barra no está, queda un botón flotante abajo a la
   derecha).
3. Click → menú con dos opciones:
   - **Original (.m4a)** — descarga directa (~2-4 s).
   - **MP3 320 kbps** — descarga, decodifica y convierte (≈15 s; muestra el
     progreso "Convirtiendo a MP3… %").
4. El archivo se guarda como `Artista - Título.m4a` o `Artista - Título.mp3` en
   la carpeta de descargas del navegador.

## Cómo funciona

- La página de Suno incrusta la URL del media original (CDN cifrado) en sus datos
  y el reproductor pide el audio al service worker del sitio (`/_sw-mango/*`).
- Para invitados, el reproductor pide el manifest con `muffleAfter=10`: el service
  worker descifra el audio pero le aplica un filtro paso-bajo después de los
  primeros 10 segundos.
- La extensión ejecuta la descarga en el **MAIN world** de la página (con
  `chrome.scripting.executeScript`) para que los `fetch` pasen por el service
  worker de Suno, y pide el manifest **sin** `muffleAfter`. Así llega el audio
  completo, descifrado y sin filtro.
- Se juntan `init.mp4` + todos los segmentos (`seg-0…N`) en un Blob MP4
  fragmentado con audio Opus.
- **M4A**: se descarga ese Blob tal cual.
- **MP3**: `OfflineAudioContext.decodeAudioData()` decodifica el MP4/Opus a PCM
  (float 48 kHz); se convierte a Int16 y se codifica con
  [`@breezystack/lamejs`](https://www.npmjs.com/package/@breezystack/lamejs)
  (port JS de LAME) a 320 kbps. El encoder se carga en el MAIN world como
  `web_accessible_resource` (`lib/lamejs.iife.js`) mediante un `<script>`.

## Estructura

| Archivo | Rol |
|---|---|
| `manifest.json` | Manifest MV3 (permisos `scripting`, host `https://suno.com/*`) |
| `background.js` | Service worker: inyecta la función de descarga/conversión en el MAIN world |
| `content.js` | Content script: botón + menú de formatos, progreso, nombre de archivo |
| `content.css` | Estilos del botón, menú y toast de error |
| `lib/lamejs.iife.js` | Encoder MP3 lamejs (build IIFE, global `lamejs`) |
| `lib/lamejs.LICENSE.txt` | Licencia de lamejs/LAME (LGPL) |
| `icons/` | Iconos 16/48/128 |

## Terceros

- `lib/lamejs.iife.js` — `@breezystack/lamejs` 1.2.7, licencia LGPL
  (port en JavaScript de [LAME](https://lame.sourceforge.io/), `lame.sourceforge.net`).
  Ver `lib/lamejs.LICENSE.txt`.

## Limitaciones

- Depende de detalles internos del sitio (service worker `/_sw-mango` y datos
  embebidos de la página). Si Suno cambia eso, puede dejar de funcionar y haber
  que ajustar `background.js`.
- El botón se inserta en `[data-testid="song-page-action-bar"]`; si Suno cambia
  el layout, aparece el botón flotante como respaldo.
- Si el service worker todavía no controla la pestaña (primera visita), el botón
  muestra un error pidiendo recargar la página o reproducir una vez la canción.
- La conversión a MP3 corre en el hilo principal de la página: con una canción de
  ~2:40 tarda ~15 s (la UI queda con el progreso en el botón). Canciones muy
  largas pueden tardar más y consumir memoria proporcional (PCM float ≈ 60 MB
  por cada 2:40).
- Solo para uso personal con canciones propias o permitidas.
