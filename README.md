# WhatsApp SoundSticker Bot

Bot de WhatsApp construido con **Node.js 22 LTS**, **TypeScript**, **Baileys (`@whiskeysockets/baileys` v7)**, **FFmpeg / FFprobe**, **Pino** y **Docker** para convertir vídeos enviados en chats de WhatsApp en **stickers animados con sonido** (y stickers animados silenciosos) de forma 100% local, sin Python ni servicios externos.

---

## 1. Investigación técnica del protocolo de Stickers con Sonido

Antes de escribir una sola línea de código se investigó el funcionamiento real del protocolo de WhatsApp Web / Multi-Device, los repositorios open-source que implementan stickers con sonido (como `coelhobugado/whatsapp-figurinhas-com-som`, `rafaelsupport/whatsapp-audio-sticker-bot` y el seguimiento en **WhiskeySockets/Baileys Issue #2932**) y el archivo `WAProto.proto` incluido en `@whiskeysockets/baileys@7.0.1`.

### Qué se conoce y qué está verificado

1. **Un sticker con sonido real en WhatsApp NO es un MP4 ni dos mensajes separados.** Es un único mensaje Protobuf cifrado E2EE que combina dos activos multimedia subidos previamente al CDN de WhatsApp:
   - Un **WebP animado** (`512x512`, `image/webp`, idealmente `<= 500 KB`, con metadatos EXIF de sticker).
   - Una pista de audio **OGG/Opus** (`audio/ogg; codecs=opus`, mono, 48 kHz) con la misma duración que la animación.

2. **Estructura binaria Protobuf verificada:**
   ```text
   WAProto.Message (raíz)
   └── field 134 (length-delimited): FutureProofMessage (audioStickerMessage)
         └── field 1 (length-delimited): inner WAProto.Message
               └── field 26 (length-delimited): WAProto.Message.StickerMessage
                     ├── campos estándar (url, directPath, mediaKey, fileSha256,
                     │   fileEncSha256, mimetype="image/webp", width=512,
                     │   height=512, isAnimated=true, contextInfo, ...)
                     └── field 26 (length-delimited): WAProto.Message.AudioMessage
                           └── campos estándar (url, directPath, mediaKey,
                               fileSha256, fileEncSha256, fileLength,
                               mimetype="audio/ogg; codecs=opus", seconds,
                               ptt=false, streamingSidecar, mediaKeyTimestamp)
   ```

3. **Limitación real comprobada en `@whiskeysockets/baileys@7.0.1`:**
   - Inspeccionando `node_modules/@whiskeysockets/baileys/WAProto/WAProto.proto`, el esquema oficial de Baileys 7.0.1 llega hasta el campo `114` en `Message` (no incluye `field 134`) y hasta el campo `23` en `StickerMessage` (no incluye `field 26`).
   - Por ello, este proyecto implementa un módulo aislado en [`src/media/sound-sticker.ts`](src/media/sound-sticker.ts) que:
     1. Sube ambos archivos usando la API oficial de Baileys (`prepareWAMessageMedia` + `sock.waUploadToServer`).
     2. Registra el `AudioMessage` asociado mediante un `WeakMap` sin contaminar el resto de mensajes.
     3. Envuelve `proto.Message.encode` (`installSoundStickerProtoPatch`) para serializar exactamente la jerarquía `134 -> 1 -> 26 -> 26` al enviar mediante `sock.relayMessage` con `mediatype: 'sticker'`.

### Limitaciones conocidas y estado de verificación

- **Protocolo no documentado / experimental:** Meta no documenta públicamente `Message.134` ni `StickerMessage.26`. Un cambio futuro en el protocolo de WhatsApp podría requerir ajustar las etiquetas en `src/media/sound-sticker.ts`.
- **Compatibilidad entre clientes:** La reproducción nativa de stickers con sonido depende de que el cliente receptor (Android, iOS o Desktop) tenga desplegada la funcionalidad de *Sound Stickers* en su versión de WhatsApp. Clientes antiguos mostrarán el sticker sin audio o como mensaje no soportado.
- **Verificación con cuenta real:** En este entorno automatizado se han verificado las pruebas unitarias, pruebas de integración, la serialización/deserialización Protobuf byte a byte (`134 -> 1 -> 26 -> 26`) y el pipeline de conversión FFmpeg, **pero no se ha escaneado un código QR con una cuenta real de WhatsApp**. Antes de desplegarlo en producción, realiza la prueba real descrita en la [Sección 7](#7-verificación-con-una-cuenta-real-de-whatsapp) utilizando una cuenta secundaria de pruebas.

---

## 2. Comandos disponibles

Todos los comandos de conversión funcionan de **dos formas**:
1. **En un solo paso:** envía el vídeo escribiendo el comando directamente en el comentario (caption), por ejemplo `.ss`.
2. **Respondiendo:** responde (cita) a un vídeo ya enviado en el chat.

| Comando | Descripción |
| :--- | :--- |
| `.ss` *(o `.sonido` / `.s -stickersound//`)* | Convierte el vídeo en un **sticker animado con sonido** (conserva el audio original). |
| `.ss -trim` | Igual que el anterior, recortando automáticamente si el vídeo excede `MAX_DURATION_SECONDS`. |
| `.s` | Convierte el vídeo en un **sticker animado sin sonido**. |
| `.s -trim` | Sticker animado sin sonido recortando automáticamente si supera la duración máxima. |
| `.help` | Muestra instrucciones de uso y límites actuales. |
| `.ping` | Comprueba que el bot está en línea y muestra el tiempo activo. |
| `.info` | Muestra configuración activa, motor y estadísticas de la sesión. |

---

## 3. Requisitos previos

- **Docker** y **Docker Compose** (recomendado), o bien:
- **Node.js 22 LTS** y **FFmpeg / FFprobe** con soporte `libwebp` y `libopus` para ejecución local.

---

## 4. Instalación y ejecución con Docker

### Paso 1: Configurar variables de entorno

Copia el archivo de ejemplo y ajusta los valores si lo deseas:

```bash
cp .env.example .env
```

Variables principales en `.env`:

- `AUTH_METHOD`: `qr` (por defecto) o `pairing`.
- `PAIRING_PHONE_NUMBER`: número internacional sin `+` (solo si `AUTH_METHOD=pairing`, ej. `34612345678`).
- `MAX_VIDEO_SIZE_MB`: tamaño máximo del vídeo descargado (por defecto `20`).
- `MAX_DURATION_SECONDS`: duración máxima permitida (por defecto `10`).
- `MAX_STICKER_SIZE_KB`: peso máximo del WebP animado (por defecto `500`).
- `AUTO_TRIM_LONG_VIDEOS`: `false` (informa y sugiere `-trim`) o `true` (recorta automáticamente).
- `MAX_CONCURRENT_JOBS`: máximo de conversiones FFmpeg simultáneas (por defecto `2`).

### Paso 2: Construir e iniciar el bot

```bash
docker compose up -d --build
```

### Paso 3: Vincular WhatsApp (QR o código de emparejamiento)

Consulta los logs en tiempo real:

```bash
docker compose logs -f
```

- **Modo QR (`AUTH_METHOD=qr`):**
  1. Verás un código QR impreso en la terminal.
  2. Abre WhatsApp en tu teléfono → **Ajustes / Menú** → **Dispositivos vinculados** → **Vincular un dispositivo**.
  3. Escanea el QR.
  4. La sesión se guardará de forma persistente en el volumen Docker `soundsticker_whatsapp_auth` (`/app/auth_info`).

- **Modo código de emparejamiento (`AUTH_METHOD=pairing`):**
  1. Configura `AUTH_METHOD=pairing` y `PAIRING_PHONE_NUMBER=346XXXXXXXX` en `.env`.
  2. Al iniciar, los logs mostrarán un código de 8 caracteres (ej. `ABCD-1234`).
  3. En WhatsApp → **Dispositivos vinculados** → **Vincular con número de teléfono**, introduce el código.

---

## 5. Despliegue en Dokploy

El proyecto está listo para desplegarse directamente en **Dokploy** mediante **Docker Compose** (recomendado) o **Application (Dockerfile)**:

- `docker-compose.yml` no fija `container_name` (evita colisiones en redeploys de Dokploy).
- Todas las variables se inyectan desde la pestaña **Environment** de Dokploy sin necesitar crear `.env` manualmente.
- El volumen `whatsapp_auth` mantiene la sesión vinculada entre despliegues.
- Incluye `HEALTHCHECK` nativo mediante `/app/tmp/.heartbeat` para que Dokploy muestre el servicio como **Healthy**.

### Pasos en Dokploy (Opción recomendada: Compose)

1. Sube este repositorio a GitHub / GitLab / Gitea.
2. En Dokploy, entra a tu proyecto → **Create Service** → **Compose**.
3. En **Provider**, selecciona tu repositorio, rama (ej. `main`) y deja **Compose Path** en `./docker-compose.yml`.
4. Ve a la pestaña **Environment** y pega las variables (para Dokploy se recomienda usar **código de emparejamiento**, ya que el visor de logs web puede deformar los QR ASCII):
   ```env
   LOG_LEVEL=info
   AUTH_METHOD=pairing
   PAIRING_PHONE_NUMBER=34612345678
   MAX_VIDEO_SIZE_MB=20
   MAX_DURATION_SECONDS=10
   MAX_STICKER_SIZE_KB=500
   AUTO_TRIM_LONG_VIDEOS=false
   MAX_CONCURRENT_JOBS=2
   STICKER_PACK_NAME=SoundSticker Bot
   STICKER_AUTHOR_NAME=SoundSticker
   ```
   *(Cambia `PAIRING_PHONE_NUMBER` por el número de WhatsApp del bot en formato internacional sin `+`, sin espacios ni guiones. Si prefieres QR, pon `AUTH_METHOD=qr` y deja `PAIRING_PHONE_NUMBER` vacío).*
5. Pulsa **Save** y luego **Deploy**.
6. Abre la pestaña **Logs** en Dokploy:
   - Si usaste `AUTH_METHOD=pairing`, verás en los logs un mensaje con `"pairingCode": "ABCD-1234"`.
   - En el teléfono del bot abre **WhatsApp → Dispositivos vinculados → Vincular un dispositivo → Vincular con el número de teléfono** e introduce ese código.
   - En pocos segundos verás: `Conexión con WhatsApp establecida correctamente. Bot listo para recibir comandos.`
7. **Importante:** Este bot no expone ningún puerto HTTP, así que **no necesitas configurar ningún dominio (Domains)** en Dokploy.

---

## 6. Operación local: iniciar, detener y actualizar

- **Iniciar el bot:**
  ```bash
  docker compose up -d
  ```
- **Ver logs en directo:**
  ```bash
  docker compose logs -f
  ```
- **Detener el bot (sin perder la sesión vinculada):**
  ```bash
  docker compose down
  ```
- **Actualizar el bot tras cambios de código o de Baileys:**
  ```bash
  git pull
  docker compose up -d --build
  ```
- **Cerrar sesión y volver a vincular otro número:**
  ```bash
  docker compose down -v
  docker compose up -d --build
  ```
  *(La opción `-v` elimina el volumen `soundsticker_whatsapp_auth` donde se almacena la sesión).*

---

## 6. Seguridad y privacidad

- **Sin almacenamiento permanente:** cada conversión crea un subdirectorio temporal aislado en `TEMP_DIR` (`/app/tmp` montado en `tmpfs` en Docker) y lo elimina en un bloque `finally`, incluso ante errores.
- **Logs anonimizados:** los números de teléfono y JIDs se enmascaran automáticamente (`346****78@s.whatsapp.net`) en [`src/utils/logger.ts`](src/utils/logger.ts).
- **Sin ejecución de shell:** FFmpeg y FFprobe se ejecutan con `child_process.spawn(..., { shell: false })` y arreglos de argumentos estrictos.
- **Validación estricta:** verificación de tamaño antes/durante la descarga, comprobación de firma binaria (*magic bytes*) y validación de streams con FFprobe.
- **Control de carga:** semáforo de concurrencia (`MAX_CONCURRENT_JOBS`) para evitar saturar CPU/RAM.
- **Credenciales protegidas:** `auth_info/` y `.env` están excluidos en `.gitignore` y `.dockerignore`.

---

## 7. Pruebas y verificación

### Pruebas automatizadas (unitarias e integración)

```bash
npm install
npm run typecheck
npm test
```

Las pruebas cubren:
- Parseo de comandos (`.s -stickersound//`, `.s`, `-trim`, `.help`, `.ping`, `.info`).
- Enmascaramiento de números de teléfono en logs.
- Validación de firmas binarias, tamaños, duración, pista de audio y semáforo de concurrencia.
- Inyección de metadatos EXIF en contenedores RIFF WebP (`VP8X`).
- Serialización y deserialización completa del Protobuf de Sound Sticker (`Message.134 -> FutureProofMessage.1 -> Message.26 -> StickerMessage.26 -> AudioMessage`) y verificación de que el parche sobre `proto.Message.encode` no afecta a mensajes normales.
- Flujo de integración de mensajes entrantes (`handleIncomingMessage`) incluyendo citas válidas, mensajes sin cita, citas no-vídeo y recuperación ante errores sin bloquear el bot.
- Conversión real con FFmpeg (si `ffmpeg` está disponible en el entorno local o dentro del contenedor Docker).

### Verificación con una cuenta real de WhatsApp

> ⚠️ **Importante:** utiliza preferiblemente una cuenta secundaria de pruebas.

1. Inicia el bot con `docker compose up -d --build` y vincula la cuenta con `docker compose logs -f`.
2. Envía un vídeo corto (3–6 segundos) con audio claro a un chat donde esté el bot.
3. Responde a ese vídeo escribiendo `.s -stickersound//`.
4. Comprueba que el bot responde:
   - `🎬 Procesando tu vídeo...`
   - Envía un único **sticker animado con icono de sonido** (al tocarlo en WhatsApp debe reproducir el audio original sincronizado).
   - `✅ ¡Tu sticker con sonido está listo!`
5. Prueba también `.s` (sticker silencioso), `.ping`, `.info`, `.help` y un vídeo de >10 segundos para verificar el aviso de recorte (`-trim`).

---

## 8. Estructura del proyecto

```text
src/
  index.ts
  config/
    environment.ts
  whatsapp/
    connection.ts
    handlers.ts
    messages.ts
  commands/
    sticker-sound.ts
    sticker.ts
    help.ts
    ping.ts
    info.ts
  media/
    downloader.ts
    ffmpeg.ts
    probe.ts
    sticker-converter.ts
    audio-extractor.ts
    sound-sticker.ts
  utils/
    logger.ts
    cleanup.ts
    validation.ts
  types/
    index.ts
tests/
  unit/
    validation.test.ts
    media.test.ts
    sound-sticker-proto.test.ts
  integration/
    message-flow.test.ts
```
