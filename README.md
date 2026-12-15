# Suno Downloader (Chrome, MV3)

Extensión no oficial para Chrome que agrega un botón **Descargar** en las páginas
de canciones de Suno (`https://suno.com/song/<uuid>`), para bajar el audio completo
(el mismo que escucha un usuario logueado, sin el filtro "muffled").

## Instalación (modo desarrollador)

1. Abrir `chrome://extensions` en Chrome.
2. Activar **Modo de desarrollador** (interruptor arriba a la derecha).
3. Click en **Cargar descomprimida**.
4. Elegir esta carpeta (`suno-downloader`).

> Nota: el navegador integrado de OpenCode no permite cargar extensiones; usar
> Chrome normal (u otro Chromium: Edge, Brave, etc.).

## Uso

1. Abrir cualquier canción en `https://suno.com/song/<uuid>`.
2. Aparece un botón **Descargar** en la barra de acciones, junto a Play / Share / ⋯
   (si la barra no está, queda un botón flotante abajo a la derecha).
3. Click → el botón muestra el progreso ("Descargando… 12/28") y al terminar
   se guarda `Artista - Título.m4a` en la carpeta de descargas del navegador.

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
- Se juntan `init.mp4` + todos los segmentos (`seg-0…N`), se arma un Blob MP4
  fragmentado con audio Opus y se dispara la descarga con un `<a download>`.

## Estructura

| Archivo | Rol |
|---|---|
| `manifest.json` | Manifest MV3 (permisos `scripting`, host `https://suno.com/*`) |
| `background.js` | Service worker: inyecta la función de descarga en el MAIN world |
| `content.js` | Content script: inyecta el botón, estado/progreso, nombre de archivo |
| `content.css` | Estilos del botón y del toast de error |
| `icons/` | Iconos 16/48/128 |

## Formato del archivo y conversión a MP3

El `.m4a` descargado es un MP4 fragmentado con audio **Opus 48 kHz** (el original
que sirve Suno). Se reproduce en Chrome, VLC, foobar2000, mpv, etc. Para MP3:

```powershell
ffmpeg -i "Artista - Título.m4a" -c:a libmp3lame -q:a 0 "Artista - Título.mp3"
```

## Limitaciones

- Depende de detalles internos del sitio (service worker `/_sw-mango` y datos
  embebidos de la página). Si Suno cambia eso, puede dejar de funcionar y haber
  que ajustar `background.js`.
- El botón se inserta en `[data-testid="song-page-action-bar"]`; si Suno cambia
  el layout, aparece el botón flotante como respaldo.
- Si el service worker todavía no controla la pestaña (primera visita), el botón
  muestra un error pidiendo recargar la página o reproducir una vez la canción.
- Solo para uso personal con canciones propias o permitidas.
