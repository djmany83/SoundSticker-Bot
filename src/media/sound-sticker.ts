import path from 'node:path';
import protobuf from 'protobufjs';
import {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  proto,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import {
  BotError,
  type AppConfig,
  type SoundStickerAssets,
  type VideoProbeMetadata,
} from '../types/index.js';
import { extractOriginalAudio } from './audio-extractor.js';
import { convertVideoToAnimatedSticker } from './sticker-converter.js';

/**
 * ============================================================================
 * PROTOCOLO DE STICKERS CON SONIDO EN WHATSAPP (IMPLEMENTACIÓN MODULAR)
 * ============================================================================
 *
 * Estructura Protobuf verificada en WhatsApp y Baileys v7:
 *
 *   WAProto.Message (raíz):
 *     └── field 26 (wire type 2): WAProto.Message.StickerMessage
 *           ├── campos estándar de StickerMessage (url, directPath, mediaKey,
 *           │   fileSha256, fileEncSha256, mimetype="image/webp", width=512,
 *           │   height=512, isAnimated=true, contextInfo, ...)
 *           └── field 26 (wire type 2): WAProto.Message.AudioMessage
 *                 └── url, mimetype="audio/ogg; codecs=opus", fileSha256,
 *                     fileLength, seconds, ptt=true, mediaKey, fileEncSha256,
 *                     directPath, mediaKeyTimestamp, waveform (64 barras)
 *
 * Limitación verificada en `@whiskeysockets/baileys@7.0.1`:
 *   - `WAProto.Message.StickerMessage` solo define hasta el campo 23 (no incluye el campo 26).
 *
 * Solución modular:
 *   1. Subimos el audio OGG/Opus y el WebP animado mediante `prepareWAMessageMedia` + `sock.waUploadToServer`.
 *   2. Registramos los bytes codificados de `AudioMessage` indexados por `sticker.fileSha256` (base64)
 *      con TTL de 1 hora (así también sobrevive a reintentos/reenvíos E2EE y sincronización multidispositivo).
 *   3. `installSoundStickerProtoPatch()` envuelve `proto.Message.StickerMessage.encode` y añade
 *      el campo 26 únicamente a los stickers registrados, dejando intactos los demás mensajes.
 */

export const MESSAGE_STICKER_FIELD = 26;
export const STICKER_EMBEDDED_AUDIO_FIELD = 26;

const WIRE_TYPE_LENGTH_DELIMITED = 2;
const STICKER_AUDIO_TAG = (STICKER_EMBEDDED_AUDIO_FIELD << 3) | WIRE_TYPE_LENGTH_DELIMITED; // 210
const AUDIO_TTL_MS = 60 * 60 * 1000;
const MAX_CACHED_AUDIOS = 200;

interface CachedAudioEntry {
  bytes: Uint8Array;
  expiresAt: number;
}

const pendingAudiosBySha256 = new Map<string, CachedAudioEntry>();
let protoPatchInstalled = false;

function sha256Key(fileSha256: Uint8Array): string {
  return Buffer.from(fileSha256).toString('base64');
}

function pruneExpiredAudios(now = Date.now()): void {
  for (const [key, entry] of pendingAudiosBySha256.entries()) {
    if (entry.expiresAt <= now) {
      pendingAudiosBySha256.delete(key);
    }
  }
  while (pendingAudiosBySha256.size > MAX_CACHED_AUDIOS) {
    const oldestKey = pendingAudiosBySha256.keys().next().value;
    if (oldestKey === undefined) break;
    pendingAudiosBySha256.delete(oldestKey);
  }
}

/**
 * Registra los bytes de `AudioMessage` asociados al `fileSha256` del sticker.
 */
export function attachSoundStickerAudio(
  stickerFileSha256: Uint8Array,
  audioMessage: proto.Message.IAudioMessage
): Uint8Array {
  pruneExpiredAudios();
  const audioBytes = proto.Message.AudioMessage.encode(
    proto.Message.AudioMessage.create(audioMessage)
  ).finish();
  pendingAudiosBySha256.set(sha256Key(stickerFileSha256), {
    bytes: audioBytes,
    expiresAt: Date.now() + AUDIO_TTL_MS,
  });
  return audioBytes;
}

export function detachSoundStickerAudio(stickerFileSha256: Uint8Array): void {
  pendingAudiosBySha256.delete(sha256Key(stickerFileSha256));
}

/**
 * Instala el parche modular sobre `proto.Message.StickerMessage.encode` una sola vez por proceso.
 */
export function installSoundStickerProtoPatch(): void {
  if (protoPatchInstalled) return;

  const StickerMessage = proto.Message.StickerMessage;
  const originalEncode = StickerMessage.encode.bind(StickerMessage);

  StickerMessage.encode = function patchedStickerMessageEncode(
    message: proto.Message.IStickerMessage,
    writer?: protobuf.Writer
  ): protobuf.Writer {
    const result = originalEncode(message, writer);
    if (message?.fileSha256) {
      const key = sha256Key(message.fileSha256);
      const entry = pendingAudiosBySha256.get(key);
      if (entry) {
        if (entry.expiresAt > Date.now()) {
          result.uint32(STICKER_AUDIO_TAG).bytes(entry.bytes);
        } else {
          pendingAudiosBySha256.delete(key);
        }
      }
    }
    return result;
  };

  protoPatchInstalled = true;
}

/**
 * Codifica directamente un `Message` con `StickerMessage` (campo 26) y `AudioMessage` embebido (campo 26).
 */
export function encodeSoundStickerMessageBytes(
  stickerMessage: proto.Message.IStickerMessage,
  audioMessage: proto.Message.IAudioMessage
): Uint8Array {
  installSoundStickerProtoPatch();
  const sha = stickerMessage.fileSha256;
  if (sha) {
    attachSoundStickerAudio(sha, audioMessage);
    return proto.Message.encode({ stickerMessage }).finish();
  }

  // Fallback si el caller no incluyó fileSha256 en un test sintético
  const audioBytes = proto.Message.AudioMessage.encode(
    proto.Message.AudioMessage.create(audioMessage)
  ).finish();
  const stickerWriter = proto.Message.StickerMessage.encode(stickerMessage);
  stickerWriter.uint32(STICKER_AUDIO_TAG).bytes(audioBytes);
  const stickerBytes = stickerWriter.finish();

  const rootWriter = protobuf.Writer.create();
  rootWriter.uint32((MESSAGE_STICKER_FIELD << 3) | WIRE_TYPE_LENGTH_DELIMITED).bytes(stickerBytes);
  return rootWriter.finish();
}

export interface DecodedSoundStickerInspection {
  hasStickerField26: boolean;
  stickerMessage: proto.Message.StickerMessage | null;
  audioMessage: proto.Message.AudioMessage | null;
}

/**
 * Decodifica un buffer binario de `WAProto.Message` para inspeccionar y verificar
 * la presencia de `StickerMessage` (campo 26) y su `AudioMessage` embebido (campo 26).
 */
export function decodeSoundStickerMessageBytes(bytes: Uint8Array): DecodedSoundStickerInspection {
  const rootReader = protobuf.Reader.create(bytes);
  let stickerBytes: Uint8Array | null = null;

  while (rootReader.pos < rootReader.len) {
    const tag = rootReader.uint32();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNumber === MESSAGE_STICKER_FIELD && wireType === WIRE_TYPE_LENGTH_DELIMITED) {
      stickerBytes = rootReader.bytes();
    } else {
      rootReader.skipType(wireType);
    }
  }

  if (!stickerBytes) {
    return { hasStickerField26: false, stickerMessage: null, audioMessage: null };
  }

  const stickerMessage = proto.Message.StickerMessage.decode(stickerBytes);
  const stickerReader = protobuf.Reader.create(stickerBytes);
  let audioBytes: Uint8Array | null = null;

  while (stickerReader.pos < stickerReader.len) {
    const tag = stickerReader.uint32();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNumber === STICKER_EMBEDDED_AUDIO_FIELD && wireType === WIRE_TYPE_LENGTH_DELIMITED) {
      audioBytes = stickerReader.bytes();
    } else {
      stickerReader.skipType(wireType);
    }
  }

  const audioMessage = audioBytes ? proto.Message.AudioMessage.decode(audioBytes) : null;

  return {
    hasStickerField26: true,
    stickerMessage,
    audioMessage,
  };
}

/**
 * Genera de forma sincronizada el WebP animado y la pista OGG/Opus original
 * a partir del vídeo descargado.
 */
export async function buildSoundStickerAssets(
  inputVideoPath: string,
  workDir: string,
  metadata: VideoProbeMetadata,
  effectiveDurationSeconds: number,
  wasTrimmed: boolean,
  config: AppConfig
): Promise<SoundStickerAssets> {
  const stickerPath = path.join(workDir, 'sticker.webp');
  const audioPath = path.join(workDir, 'audio.ogg');

  const [sticker, audio] = await Promise.all([
    convertVideoToAnimatedSticker({
      inputPath: inputVideoPath,
      outputPath: stickerPath,
      maxDurationSeconds: effectiveDurationSeconds,
      maxSizeBytes: config.maxStickerSizeBytes,
      dimension: config.stickerDimension,
      fps: config.stickerFps,
      packName: config.stickerPackName,
      authorName: config.stickerAuthorName,
      ffmpegPath: config.ffmpegPath,
    }),
    extractOriginalAudio({
      inputPath: inputVideoPath,
      outputPath: audioPath,
      maxDurationSeconds: effectiveDurationSeconds,
      ffmpegPath: config.ffmpegPath,
    }),
  ]);

  return {
    sticker,
    audio,
    durationSeconds: Math.min(metadata.durationSeconds, effectiveDurationSeconds),
    wasTrimmed,
  };
}

function resolveOwnJidForChat(sock: WASocket, chatJid: string): string {
  const me = sock.user as { id?: string; lid?: string } | undefined;
  if (chatJid.endsWith('@lid') && me?.lid) {
    return me.lid;
  }
  return me?.id ?? '';
}

/**
 * Sube ambos medios cifrados a WhatsApp y envía un único mensaje de Sound Sticker
 * (StickerMessage con AudioMessage en el campo 26, ptt=true y waveform).
 */
export async function sendSoundSticker(
  sock: WASocket,
  chatJid: string,
  assets: SoundStickerAssets,
  quotedMessage: WAMessage | undefined,
  logger: Logger
): Promise<string> {
  installSoundStickerProtoPatch();

  try {
    const upload = sock.waUploadToServer;
    const seconds = Math.max(1, Math.round(assets.durationSeconds));

    const [preparedAudio, preparedSticker] = await Promise.all([
      prepareWAMessageMedia(
        {
          audio: assets.audio.buffer,
          mimetype: assets.audio.mimetype,
          seconds,
        },
        {
          upload,
          logger: logger as unknown as Parameters<typeof prepareWAMessageMedia>[1]['logger'],
        }
      ),
      prepareWAMessageMedia(
        {
          sticker: assets.sticker.buffer,
          isAnimated: true,
        },
        {
          upload,
          logger: logger as unknown as Parameters<typeof prepareWAMessageMedia>[1]['logger'],
        }
      ),
    ]);

    if (!preparedSticker.stickerMessage || !preparedAudio.audioMessage) {
      throw new BotError(
        'SEND_FAILED',
        '❌ No se pudieron subir los archivos del sticker con sonido a WhatsApp.',
        'prepareWAMessageMedia no devolvió stickerMessage o audioMessage'
      );
    }

    const uploadedAudio = preparedAudio.audioMessage;
    const uploadedSticker = preparedSticker.stickerMessage;

    const audioPayload: proto.Message.IAudioMessage = {
      url: uploadedAudio.url,
      mimetype: assets.audio.mimetype,
      fileSha256: uploadedAudio.fileSha256,
      fileLength: uploadedAudio.fileLength,
      seconds,
      ptt: true,
      mediaKey: uploadedAudio.mediaKey,
      fileEncSha256: uploadedAudio.fileEncSha256,
      directPath: uploadedAudio.directPath,
      mediaKeyTimestamp: uploadedAudio.mediaKeyTimestamp || Math.floor(Date.now() / 1000),
      waveform: assets.audio.waveform,
    };

    uploadedSticker.mimetype = 'image/webp';
    uploadedSticker.width = assets.sticker.width;
    uploadedSticker.height = assets.sticker.height;
    uploadedSticker.isAnimated = true;

    if (!uploadedSticker.fileSha256) {
      throw new BotError(
        'SEND_FAILED',
        '❌ Error interno al preparar la huella del sticker.',
        'uploadedSticker.fileSha256 ausente'
      );
    }

    attachSoundStickerAudio(uploadedSticker.fileSha256, audioPayload);

    const fullMessage = generateWAMessageFromContent(
      chatJid,
      { stickerMessage: uploadedSticker },
      {
        quoted: quotedMessage,
        userJid: resolveOwnJidForChat(sock, chatJid),
      }
    );

    if (!fullMessage.message || !fullMessage.key.id) {
      throw new BotError(
        'SEND_FAILED',
        '❌ No se pudo construir el mensaje de sticker con sonido.',
        'generateWAMessageFromContent devolvió mensaje o key.id vacío'
      );
    }

    await sock.relayMessage(chatJid, fullMessage.message, {
      messageId: fullMessage.key.id,
    });

    return fullMessage.key.id;
  } catch (err) {
    if (err instanceof BotError) throw err;
    throw new BotError(
      'SEND_FAILED',
      '❌ Error al enviar el sticker con sonido por WhatsApp.',
      `Error enviando sound sticker: ${err instanceof Error ? err.message : String(err)}`,
      err
    );
  }
}
