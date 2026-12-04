import {
  extractMessageContent,
  type WAMessage,
  type proto,
} from '@whiskeysockets/baileys';
import { BotError, type QuotedVideoInfo } from '../types/index.js';

/**
 * Extrae el texto legible de un mensaje de WhatsApp (texto normal, extendido,
 * o caption de imagen/vídeo), desenvolviendo contenedores efímeros o view-once.
 */
export function extractTextFromMessage(message: WAMessage): string {
  const unwrapped = extractMessageContent(message.message);
  if (!unwrapped) return '';

  return (
    unwrapped.conversation ??
    unwrapped.extendedTextMessage?.text ??
    unwrapped.imageMessage?.caption ??
    unwrapped.videoMessage?.caption ??
    ''
  ).trim();
}

function getContextInfo(unwrapped: proto.IMessage): proto.IContextInfo | null | undefined {
  return (
    unwrapped.extendedTextMessage?.contextInfo ??
    unwrapped.imageMessage?.contextInfo ??
    unwrapped.videoMessage?.contextInfo ??
    unwrapped.documentMessage?.contextInfo ??
    unwrapped.audioMessage?.contextInfo ??
    unwrapped.stickerMessage?.contextInfo
  );
}

/**
 * Extrae y valida el vídeo objetivo:
 * 1. Si el propio mensaje contiene un vídeo (ej. enviado con caption `.ss` o `.s`), usa ese vídeo.
 * 2. En caso contrario, busca el vídeo en el mensaje citado al que respondió el usuario.
 *
 * Lanza errores tipados claros si no hay vídeo adjunto ni citado.
 */
export function extractQuotedVideo(message: WAMessage): QuotedVideoInfo {
  const unwrapped = extractMessageContent(message.message);
  if (!unwrapped) {
    throw new BotError(
      'NO_QUOTED_MESSAGE',
      '❌ Envía un vídeo con el comando en el comentario o responde a un vídeo para convertirlo en sticker.',
      'Mensaje entrante sin contenido utilizable'
    );
  }

  // Caso 1: el comando viene directamente en el caption de un vídeo
  if (unwrapped.videoMessage) {
    return {
      stanzaId: message.key.id ?? '',
      participant: message.key.participant ?? undefined,
      videoMessage: unwrapped.videoMessage,
      quotedMessage: unwrapped,
      syntheticMessage: message,
    };
  }

  // Caso 2: el usuario respondió (citó) a un mensaje anterior
  const contextInfo = getContextInfo(unwrapped);
  const rawQuoted = contextInfo?.quotedMessage;

  if (!rawQuoted || !contextInfo?.stanzaId) {
    throw new BotError(
      'NO_QUOTED_MESSAGE',
      '❌ No respondiste a ningún mensaje. Responde a un vídeo con `.ss` (o envía el vídeo con `.ss` en el comentario).',
      'contextInfo.quotedMessage ausente'
    );
  }

  const unwrappedQuoted = extractMessageContent(rawQuoted);
  const videoMessage = unwrappedQuoted?.videoMessage;

  if (!videoMessage) {
    throw new BotError(
      'QUOTED_NOT_VIDEO',
      '❌ El mensaje citado no contiene un vídeo. Responde a un vídeo válido.',
      `El mensaje citado tiene claves: ${Object.keys(unwrappedQuoted ?? {}).join(', ')}`
    );
  }

  const chatJid = message.key.remoteJid ?? '';
  const participant = contextInfo.participant ?? undefined;

  const syntheticMessage: WAMessage = {
    key: {
      remoteJid: chatJid,
      id: contextInfo.stanzaId,
      fromMe: false,
      participant,
    },
    message: {
      videoMessage,
    },
  };

  return {
    stanzaId: contextInfo.stanzaId,
    participant,
    videoMessage,
    quotedMessage: rawQuoted,
    syntheticMessage,
  };
}
