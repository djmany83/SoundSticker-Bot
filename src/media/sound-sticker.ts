import path from 'node:path';
import protobuf from 'protobufjs';
import {
  generateMessageIDV2,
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
 * Estructura Protobuf observada en clientes de WhatsApp (2025-2026) y proyectos
 * open-source de Baileys (ej. Issue #2932 en WhiskeySockets/Baileys):
 *
 *   WAProto.Message (root):
 *     ├── field 134 (wire type 2): FutureProofMessage (audioStickerMessage)
 *     │     └── field 1 (wire type 2): inner WAProto.Message
 *     │           └── field 26 (wire type 2): WAProto.Message.StickerMessage
 *     │                 ├── ...campos estándar de StickerMessage (url, directPath,
 *     │                 │      mediaKey, fileSha256, fileEncSha256, mimetype,
 *     │                 │      width=512, height=512, isAnimated=true, etc.)
 *     │                 └── field 26 (wire type 2): WAProto.Message.AudioMessage
 *     │                       └── ...campos estándar de AudioMessage (url, directPath,
 *     │                              mediaKey, fileSha256, fileEncSha256, fileLength,
 *     │                              mimetype="audio/ogg; codecs=opus", seconds,
 *     │                              ptt=false, streamingSidecar, mediaKeyTimestamp)
 *     └── otros campos de nivel superior si existen (ej. messageContextInfo)
 *
 * Limitación verificada en `@whiskeysockets/baileys@7.0.1`:
 *   - `WAProto.Message` solo define hasta el campo 114 (no incluye el campo 134).
 *   - `WAProto.Message.StickerMessage` solo define hasta el campo 23 (no incluye el campo 26).
 *
 * Solución modular:
 *   1. Subimos ambos archivos (WebP animado + OGG/Opus) a los servidores de WhatsApp
 *      usando el pipeline oficial de Baileys (`prepareWAMessageMedia` + `sock.waUploadToServer`).
 *   2. Asociamos el `AudioMessage` generado al objeto `Message` mediante un `WeakMap` interno.
 *   3. `installSoundStickerProtoPatch()` envuelve `proto.Message.encode` de forma segura
 *      y no intrusiva: solo intercepta mensajes registrados en el `WeakMap`; el resto de
 *      mensajes de WhatsApp se codifican con el encoder original sin cambios.
 *   4. Al enviar con `sock.relayMessage()`, Baileys detecta `message.stickerMessage`
 *      para asignar `type="media"` y `mediatype="sticker"` en el nodo XMPP/WABinary,
 *      mientras el payload cifrado E2EE contiene el protobuf nativo Field 134 -> 1 -> 26 -> 26.
 */

export const SOUND_STICKER_WRAPPER_FIELD = 134;
export const FUTURE_PROOF_INNER_MESSAGE_FIELD = 1;
export const MESSAGE_STICKER_FIELD = 26;
export const STICKER_EMBEDDED_AUDIO_FIELD = 26;

const WIRE_TYPE_LENGTH_DELIMITED = 2;

const pendingSoundStickerAudios = new WeakMap<object, proto.Message.IAudioMessage>();
let protoPatchInstalled = false;

function makeTag(fieldNumber: number, wireType = WIRE_TYPE_LENGTH_DELIMITED): number {
  return (fieldNumber << 3) | wireType;
}

/**
 * Codifica un `StickerMessage` con un `AudioMessage` embebido en el campo 26,
 * envuelto en `FutureProofMessage` en el campo 134 de `WAProto.Message`.
 */
export function encodeSoundStickerMessageBytes(
  stickerMessage: proto.Message.IStickerMessage,
  audioMessage: proto.Message.IAudioMessage,
  extraRootFields?: Omit<proto.IMessage, 'stickerMessage'>,
  baseEncode: (msg: proto.IMessage, writer?: protobuf.Writer) => protobuf.Writer = proto.Message.encode.bind(
    proto.Message
  )
): Uint8Array {
  // 1. Codificar AudioMessage estándar
  const audioBytes = proto.Message.AudioMessage.encode(audioMessage).finish();

  // 2. Codificar StickerMessage estándar + campo 26 (AudioMessage)
  const stickerWriter = proto.Message.StickerMessage.encode(stickerMessage);
  stickerWriter.uint32(makeTag(STICKER_EMBEDDED_AUDIO_FIELD)).bytes(audioBytes);
  const stickerWithAudioBytes = stickerWriter.finish();

  // 3. Codificar inner Message con campo 26 (StickerMessage modificado)
  const innerMessageWriter = protobuf.Writer.create();
  innerMessageWriter.uint32(makeTag(MESSAGE_STICKER_FIELD)).bytes(stickerWithAudioBytes);
  const innerMessageBytes = innerMessageWriter.finish();

  // 4. Codificar FutureProofMessage con campo 1 (inner Message)
  const futureProofWriter = protobuf.Writer.create();
  futureProofWriter.uint32(makeTag(FUTURE_PROOF_INNER_MESSAGE_FIELD)).bytes(innerMessageBytes);
  const futureProofBytes = futureProofWriter.finish();

  // 5. Codificar root Message con campos auxiliares (si hay) + campo 134 (FutureProofMessage)
  const rootWriter =
    extraRootFields && Object.keys(extraRootFields).length > 0
      ? baseEncode(extraRootFields, protobuf.Writer.create())
      : protobuf.Writer.create();

  rootWriter.uint32(makeTag(SOUND_STICKER_WRAPPER_FIELD)).bytes(futureProofBytes);
  return rootWriter.finish();
}

export interface DecodedSoundStickerInspection {
  hasWrapperField134: boolean;
  stickerMessage: proto.Message.StickerMessage | null;
  audioMessage: proto.Message.AudioMessage | null;
}

/**
 * Decodifica un buffer binario de `WAProto.Message` para inspeccionar y verificar
 * en tests la estructura Field 134 -> Field 1 -> Field 26 (Sticker) -> Field 26 (Audio).
 */
export function decodeSoundStickerMessageBytes(bytes: Uint8Array): DecodedSoundStickerInspection {
  const rootReader = protobuf.Reader.create(bytes);
  let futureProofBytes: Uint8Array | null = null;

  while (rootReader.pos < rootReader.len) {
    const tag = rootReader.uint32();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNumber === SOUND_STICKER_WRAPPER_FIELD && wireType === WIRE_TYPE_LENGTH_DELIMITED) {
      futureProofBytes = rootReader.bytes();
    } else {
      rootReader.skipType(wireType);
    }
  }

  if (!futureProofBytes) {
    return { hasWrapperField134: false, stickerMessage: null, audioMessage: null };
  }

  const fpReader = protobuf.Reader.create(futureProofBytes);
  let innerMsgBytes: Uint8Array | null = null;
  while (fpReader.pos < fpReader.len) {
    const tag = fpReader.uint32();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNumber === FUTURE_PROOF_INNER_MESSAGE_FIELD && wireType === WIRE_TYPE_LENGTH_DELIMITED) {
      innerMsgBytes = fpReader.bytes();
    } else {
      fpReader.skipType(wireType);
    }
  }

  if (!innerMsgBytes) {
    return { hasWrapperField134: true, stickerMessage: null, audioMessage: null };
  }

  const innerReader = protobuf.Reader.create(innerMsgBytes);
  let stickerBytes: Uint8Array | null = null;
  while (innerReader.pos < innerReader.len) {
    const tag = innerReader.uint32();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNumber === MESSAGE_STICKER_FIELD && wireType === WIRE_TYPE_LENGTH_DELIMITED) {
      stickerBytes = innerReader.bytes();
    } else {
      innerReader.skipType(wireType);
    }
  }

  if (!stickerBytes) {
    return { hasWrapperField134: true, stickerMessage: null, audioMessage: null };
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
    hasWrapperField134: true,
    stickerMessage,
    audioMessage,
  };
}

/**
 * Registra un mensaje para que `proto.Message.encode` lo serialice como Sound Sticker nativo.
 */
export function attachSoundStickerAudio(
  message: proto.IMessage,
  audioMessage: proto.Message.IAudioMessage
): proto.IMessage {
  pendingSoundStickerAudios.set(message, audioMessage);
  return message;
}

/**
 * Instala el parche modular sobre `proto.Message.encode` una sola vez por proceso.
 */
export function installSoundStickerProtoPatch(): void {
  if (protoPatchInstalled) return;

  const originalEncode = proto.Message.encode.bind(proto.Message);

  proto.Message.encode = function patchedMessageEncode(
    message: proto.IMessage,
    writer?: protobuf.Writer
  ): protobuf.Writer {
    if (message && typeof message === 'object') {
      const embeddedAudio = pendingSoundStickerAudios.get(message);
      if (embeddedAudio && message.stickerMessage) {
        const { stickerMessage, ...rest } = message;
        const encodedBytes = encodeSoundStickerMessageBytes(
          stickerMessage,
          embeddedAudio,
          rest,
          originalEncode
        );

        if (!writer) {
          const targetWriter = protobuf.Writer.create();
          // Copiamos los bytes ya serializados al writer
          targetWriter.len += encodedBytes.length;
          const finishOriginal = targetWriter.finish.bind(targetWriter);
          targetWriter.finish = () => encodedBytes;
          void finishOriginal;
          return targetWriter;
        }

        // Si nos pasan un writer (ej. dentro de deviceSentMessage.message), escribimos los bytes crudos
        const rawWriter = writer as protobuf.Writer & {
          _push?: (
            fn: (val: Uint8Array, buf: Uint8Array, pos: number) => void,
            len: number,
            val: Uint8Array
          ) => protobuf.Writer;
        };
        if (typeof rawWriter._push === 'function') {
          rawWriter._push(
            (val: Uint8Array, buf: Uint8Array, pos: number) => {
              buf.set(val, pos);
            },
            encodedBytes.length,
            encodedBytes
          );
          return writer;
        }

        return originalEncode(message, writer);
      }
    }

    return originalEncode(message, writer);
  };

  protoPatchInstalled = true;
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

/**
 * Sube ambos medios cifrados a WhatsApp y envía un único mensaje Protobuf de Sound Sticker
 * al chat correspondiente respondiendo al mensaje original.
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

    const [preparedSticker, preparedAudio] = await Promise.all([
      prepareWAMessageMedia(
        {
          sticker: assets.sticker.buffer,
        },
        {
          upload,
          logger: logger as unknown as Parameters<typeof prepareWAMessageMedia>[1]['logger'],
        }
      ),
      prepareWAMessageMedia(
        {
          audio: assets.audio.buffer,
          mimetype: assets.audio.mimetype,
          ptt: false,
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

    const stickerMessage: proto.Message.IStickerMessage = {
      ...preparedSticker.stickerMessage,
      mimetype: 'image/webp',
      width: assets.sticker.width,
      height: assets.sticker.height,
      isAnimated: true,
      stickerSentTs: Date.now(),
      contextInfo: quotedMessage?.key?.id
        ? {
            stanzaId: quotedMessage.key.id,
            participant: quotedMessage.key.participant ?? undefined,
            quotedMessage: quotedMessage.message ?? undefined,
          }
        : undefined,
    };

    const audioMessage: proto.Message.IAudioMessage = {
      ...preparedAudio.audioMessage,
      mimetype: assets.audio.mimetype,
      seconds: Math.max(1, Math.round(assets.durationSeconds)),
      ptt: false,
    };

    const messagePayload: proto.IMessage = attachSoundStickerAudio(
      { stickerMessage },
      audioMessage
    );

    const messageId = generateMessageIDV2(sock.user?.id);
    await sock.relayMessage(chatJid, messagePayload, {
      messageId,
      additionalAttributes: {
        mediatype: 'sticker',
      },
    });

    return messageId;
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
