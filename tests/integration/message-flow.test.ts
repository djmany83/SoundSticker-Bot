import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/environment.js';
import { BotError, type BotStats } from '../../src/types/index.js';
import { createLogger } from '../../src/utils/logger.js';
import { ConcurrencyLimiter } from '../../src/utils/validation.js';
import { handleIncomingMessage } from '../../src/whatsapp/handlers.js';

function createMockSocket() {
  const sentMessages: Array<{ jid: string; content: unknown; options?: unknown }> = [];
  const sock = {
    sendMessage: vi.fn(async (jid: string, content: unknown, options?: unknown) => {
      sentMessages.push({ jid, content, options });
      return { key: { id: 'mock-sent-id', remoteJid: jid, fromMe: true } };
    }),
  } as unknown as WASocket;

  return { sock, sentMessages };
}

function createDeps() {
  const config = loadConfig({
    LOG_LEVEL: 'silent',
    MAX_CONCURRENT_JOBS: '2',
  });
  const logger = createLogger('silent');
  const stats: BotStats = {
    startedAt: new Date(),
    totalProcessed: 0,
    totalSoundStickers: 0,
    totalSilentStickers: 0,
    totalErrors: 0,
    activeJobs: 0,
  };
  const limiter = new ConcurrencyLimiter(config.maxConcurrentJobs);
  return { config, logger, stats, limiter };
}

describe('Integración de flujo de mensajes', () => {
  it('responde a .ping, .help y .info en el mismo chat', async () => {
    const { sock, sentMessages } = createMockSocket();
    const deps = createDeps();

    const makeTextMsg = (text: string): WAMessage => ({
      key: { remoteJid: '34600000001@s.whatsapp.net', id: `id-${text}`, fromMe: false },
      message: { conversation: text },
    });

    await handleIncomingMessage(sock, makeTextMsg('.ping'), deps);
    await handleIncomingMessage(sock, makeTextMsg('.help'), deps);
    await handleIncomingMessage(sock, makeTextMsg('.info'), deps);

    expect(sentMessages).toHaveLength(3);
    expect(sentMessages[0]?.jid).toBe('34600000001@s.whatsapp.net');
    expect((sentMessages[0]?.content as { text: string }).text).toContain('Pong');
    expect((sentMessages[1]?.content as { text: string }).text).toContain('.s -stickersound//');
    expect((sentMessages[2]?.content as { text: string }).text).toContain('SoundSticker');
  });

  it('informa error claro cuando .s -stickersound// no cita ningún mensaje', async () => {
    const { sock, sentMessages } = createMockSocket();
    const deps = createDeps();

    const msgWithoutQuote: WAMessage = {
      key: { remoteJid: '34600000002@s.whatsapp.net', id: 'no-quote-1', fromMe: false },
      message: { conversation: '.s -stickersound//' },
    };

    const handled = await handleIncomingMessage(sock, msgWithoutQuote, deps);
    expect(handled).toBe(true);
    expect(sentMessages).toHaveLength(1);
    expect((sentMessages[0]?.content as { text: string }).text).toMatch(/No respondiste/i);
  });

  it('informa error claro cuando el mensaje citado no es un vídeo', async () => {
    const { sock, sentMessages } = createMockSocket();
    const deps = createDeps();

    const msgQuotingText: WAMessage = {
      key: { remoteJid: '34600000003@s.whatsapp.net', id: 'quote-text-1', fromMe: false },
      message: {
        extendedTextMessage: {
          text: '.s -stickersound//',
          contextInfo: {
            stanzaId: 'quoted-text-id',
            quotedMessage: {
              conversation: 'Esto es texto, no vídeo',
            },
          },
        },
      },
    };

    await handleIncomingMessage(sock, msgQuotingText, deps);
    expect(sentMessages).toHaveLength(1);
    expect((sentMessages[0]?.content as { text: string }).text).toMatch(/no contiene un vídeo/i);
  });

  it('nunca se bloquea ante un error inesperado y sigue respondiendo mensajes posteriores', async () => {
    const { sock, sentMessages } = createMockSocket();
    const deps = createDeps();

    const failingVideoCmd: WAMessage = {
      key: { remoteJid: '34600000004@s.whatsapp.net', id: 'video-cmd-1', fromMe: false },
      message: {
        extendedTextMessage: {
          text: '.s -stickersound//',
          contextInfo: {
            stanzaId: 'quoted-video-id',
            quotedMessage: {
              videoMessage: {
                mimetype: 'video/mp4',
                seconds: 5,
              },
            },
          },
        },
      },
    };

    await handleIncomingMessage(sock, failingVideoCmd, {
      ...deps,
      commandHandlers: {
        'sticker-sound': async () => {
          throw new Error('fallo inesperado de red');
        },
      },
    });

    expect(sentMessages).toHaveLength(1);
    expect((sentMessages[0]?.content as { text: string }).text).toBe(
      '❌ No se pudo convertir el vídeo. Comprueba que el archivo cumple los requisitos.'
    );

    // El bot debe seguir operativo tras el error
    await handleIncomingMessage(
      sock,
      {
        key: { remoteJid: '34600000004@s.whatsapp.net', id: 'ping-after-err', fromMe: false },
        message: { conversation: '.ping' },
      },
      deps
    );
    expect(sentMessages).toHaveLength(2);
    expect((sentMessages[1]?.content as { text: string }).text).toContain('Pong');
  });

  it('propaga mensajes de BotError específicos al usuario', async () => {
    const { sock, sentMessages } = createMockSocket();
    const deps = createDeps();

    const msg: WAMessage = {
      key: { remoteJid: '34600000005@s.whatsapp.net', id: 'err-specific', fromMe: false },
      message: { conversation: '.s' },
    };

    await handleIncomingMessage(sock, msg, {
      ...deps,
      commandHandlers: {
        sticker: async () => {
          throw new BotError('VIDEO_TOO_LARGE', '❌ El vídeo supera el tamaño máximo permitido.');
        },
      },
    });

    expect(sentMessages).toHaveLength(1);
    expect((sentMessages[0]?.content as { text: string }).text).toContain('tamaño máximo');
  });

  it('permite usar .ss directamente en el caption de un vídeo sin tener que citarlo', async () => {
    const { sock } = createMockSocket();
    const deps = createDeps();
    const spy = vi.fn(async () => undefined);

    const videoWithCaption: WAMessage = {
      key: { remoteJid: '34600000006@s.whatsapp.net', id: 'video-caption-1', fromMe: false },
      message: {
        videoMessage: {
          caption: '.ss',
          mimetype: 'video/mp4',
          seconds: 4,
        },
      },
    };

    const handled = await handleIncomingMessage(sock, videoWithCaption, {
      ...deps,
      commandHandlers: {
        'sticker-sound': spy,
      },
    });

    expect(handled).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
