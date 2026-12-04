import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import {
  BotError,
  type AppConfig,
  type BotStats,
  type CommandContext,
} from '../types/index.js';
import { handleHelpCommand } from '../commands/help.js';
import { handleInfoCommand } from '../commands/info.js';
import { handlePingCommand } from '../commands/ping.js';
import { handleStickerSoundCommand } from '../commands/sticker-sound.js';
import { handleStickerCommand } from '../commands/sticker.js';
import { ConcurrencyLimiter, parseCommand } from '../utils/validation.js';
import { extractTextFromMessage } from './messages.js';

export interface MessageHandlerDeps {
  config: AppConfig;
  logger: Logger;
  stats: BotStats;
  limiter: ConcurrencyLimiter;
  commandHandlers?: {
    'sticker-sound'?: (ctx: CommandContext, limiter: ConcurrencyLimiter) => Promise<void>;
    sticker?: (ctx: CommandContext, limiter: ConcurrencyLimiter) => Promise<void>;
    help?: (ctx: CommandContext) => Promise<void>;
    ping?: (ctx: CommandContext) => Promise<void>;
    info?: (ctx: CommandContext) => Promise<void>;
  };
}

/**
 * Procesa un único mensaje entrante de WhatsApp de forma aislada y resiliente.
 * Nunca propaga excepciones no controladas que puedan bloquear el bot.
 */
export async function handleIncomingMessage(
  sock: WASocket,
  message: WAMessage,
  deps: MessageHandlerDeps
): Promise<boolean> {
  const chatJid = message.key.remoteJid;
  if (!chatJid || chatJid === 'status@broadcast' || !message.message) {
    return false;
  }

  const text = extractTextFromMessage(message);
  const command = parseCommand(text);
  if (!command) {
    return false;
  }

  const senderJid = message.key.participant ?? chatJid;

  const replyText = async (body: string): Promise<void> => {
    await sock.sendMessage(chatJid, { text: body }, { quoted: message });
  };

  const ctx: CommandContext = {
    sock,
    message,
    chatJid,
    senderJid,
    text,
    command,
    config: deps.config,
    logger: deps.logger,
    stats: deps.stats,
    replyText,
  };

  deps.logger.info(
    {
      chatJid,
      senderJid,
      command: command.name,
      trimRequested: command.trimRequested,
    },
    'Comando recibido'
  );

  const handlers = {
    'sticker-sound': deps.commandHandlers?.['sticker-sound'] ?? handleStickerSoundCommand,
    sticker: deps.commandHandlers?.sticker ?? handleStickerCommand,
    help: deps.commandHandlers?.help ?? handleHelpCommand,
    ping: deps.commandHandlers?.ping ?? handlePingCommand,
    info: deps.commandHandlers?.info ?? handleInfoCommand,
  };

  try {
    switch (command.name) {
      case 'sticker-sound':
        await handlers['sticker-sound'](ctx, deps.limiter);
        break;
      case 'sticker':
        await handlers.sticker(ctx, deps.limiter);
        break;
      case 'help':
        await handlers.help(ctx);
        break;
      case 'ping':
        await handlers.ping(ctx);
        break;
      case 'info':
        await handlers.info(ctx);
        break;
    }
    return true;
  } catch (err) {
    const userMessage =
      err instanceof BotError
        ? err.userMessage
        : '❌ No se pudo convertir el vídeo. Comprueba que el archivo cumple los requisitos.';

    deps.logger.error(
      {
        chatJid,
        senderJid,
        command: command.name,
        code: err instanceof BotError ? err.code : 'UNHANDLED',
        err,
      },
      'Error ejecutando comando'
    );

    try {
      await replyText(userMessage);
    } catch (replyErr) {
      deps.logger.error({ chatJid, err: replyErr }, 'No se pudo enviar el mensaje de error al chat');
    }

    return true;
  }
}

/**
 * Registra el listener `messages.upsert` en el socket de Baileys.
 */
export function registerMessageHandlers(sock: WASocket, deps: MessageHandlerDeps): void {
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      // Ejecutar cada comando de forma independiente para no bloquear el bucle de eventos
      void handleIncomingMessage(sock, msg, deps);
    }
  });
}
