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
 * Extrae y valida el vídeo contenido en el mensaje citado al que respondió el usuario.
 * Lanza errores tipados claros si el usuario no respondió a ningún mensaje o si
 * el mensaje citado no es un vídeo.
 */
export function extractQuotedVideo(message: WAMessage): QuotedVideoInfo {
  const unwrapped = extractMessageContent(message.message);
  if (!unwrapped) {
    throw new BotError(
      'NO_QUOTED_MESSAGE',
      '❌ Debes responder a un vídeo con el comando para convertirlo en sticker.',
      'Mensaje entrante sin contenido utilizable'
    );
  }

  const contextInfo = getContextInfo(unwrapped);
  const rawQuoted = contextInfo?.quotedMessage;

  if (!rawQuoted || !contextInfo?.stanzaId) {
    throw new BotError(
      'NO_QUOTED_MESSAGE',
      '❌ No respondiste a ningún mensaje. Responde directamente a un vídeo con el comando.',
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
