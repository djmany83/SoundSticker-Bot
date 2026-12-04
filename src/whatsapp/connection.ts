import fs from 'node:fs/promises';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import type { Logger } from 'pino';
import type { AppConfig, BotStats } from '../types/index.js';
import { installSoundStickerProtoPatch } from '../media/sound-sticker.js';
import { ConcurrencyLimiter } from '../utils/validation.js';
import { registerMessageHandlers } from './handlers.js';

interface BoomLikeError {
  message?: string;
  data?: unknown;
  output?: {
    statusCode?: number;
  };
}

export interface WhatsAppClientController {
  stop: () => Promise<void>;
}

/**
 * Inicia y mantiene la conexión con WhatsApp Web mediante Baileys,
 * soportando vinculación por QR o código de emparejamiento y reconexión automática.
 */
export async function startWhatsAppConnection(
  config: AppConfig,
  logger: Logger,
  stats: BotStats
): Promise<WhatsAppClientController> {
  installSoundStickerProtoPatch();
  await fs.mkdir(config.authDir, { recursive: true });

  const limiter = new ConcurrencyLimiter(config.maxConcurrentJobs);
  let activeSocket: WASocket | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let stopped = false;
  let reconnectAttempt = 0;

  // Silenciar el exceso de logs internos de Baileys salvo en modo debug/trace
  const baileysLogger = logger.child(
    { module: 'baileys' },
    { level: config.logLevel === 'debug' || config.logLevel === 'trace' ? config.logLevel : 'warn' }
  );

  const connect = async (): Promise<void> => {
    if (stopped) return;

    const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
    let versionInfo = await fetchLatestWaWebVersion();
    if (!versionInfo.isLatest) {
      versionInfo = await fetchLatestBaileysVersion();
    }
    const { version, isLatest } = versionInfo;

    logger.info(
      { waVersion: version.join('.'), isLatest, authMethod: config.authMethod },
      'Conectando con WhatsApp Web mediante Baileys'
    );

    const sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      logger: baileysLogger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    });

    activeSocket = sock;
    let pairingCodeRequested = false;

    sock.ev.on('creds.update', () => {
      void saveCreds().catch((err) => {
        logger.error({ err }, 'Error guardando credenciales de sesión');
      });
    });

    registerMessageHandlers(sock, {
      config,
      logger,
      stats,
      limiter,
    });

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr && config.authMethod === 'qr') {
        logger.info('Escanea este código QR desde WhatsApp → Dispositivos vinculados:');
        qrcode.generate(qr, { small: true });
      }

      // En modo pairing, solicitar el código cuando el handshake con WhatsApp ya está listo (al emitirse qr)
      if (
        qr &&
        config.authMethod === 'pairing' &&
        !state.creds.registered &&
        !pairingCodeRequested
      ) {
        pairingCodeRequested = true;
        void sock
          .requestPairingCode(config.pairingPhoneNumber)
          .then((code) => {
            const formatted = code.match(/.{1,4}/g)?.join('-') ?? code;
            logger.info(
              { pairingCode: formatted },
              'Código de emparejamiento generado. Ingrésalo en WhatsApp → Dispositivos vinculados → Vincular con número de teléfono.'
            );
          })
          .catch((err) => {
            pairingCodeRequested = false;
            logger.error({ err }, 'No se pudo solicitar el código de emparejamiento');
          });
      }

      if (connection === 'open') {
        reconnectAttempt = 0;
        logger.info('Conexión con WhatsApp establecida correctamente. Bot listo para recibir comandos.');
      }

      if (connection === 'close') {
        const boomErr = lastDisconnect?.error as BoomLikeError | undefined;
        const statusCode = boomErr?.output?.statusCode;
        const shouldReconnect = !stopped && statusCode !== DisconnectReason.loggedOut;

        logger.warn(
          {
            statusCode,
            reason: boomErr?.message,
            data: boomErr?.data,
            shouldReconnect,
          },
          'Conexión con WhatsApp cerrada'
        );

        if (statusCode === DisconnectReason.loggedOut) {
          logger.error(
            'Sesión cerrada desde el teléfono (loggedOut). Elimina el contenido del directorio de sesión y reinicia el bot para volver a vincular.'
          );
          return;
        }

        if (shouldReconnect) {
          reconnectAttempt += 1;
          const delayMs = Math.min(30_000, 2000 * Math.pow(1.5, reconnectAttempt - 1));
          logger.info({ delayMs: Math.round(delayMs), attempt: reconnectAttempt }, 'Programando reconexión...');
          reconnectTimer = setTimeout(() => {
            void connect().catch((err) => {
              logger.error({ err }, 'Error al reintentar conexión con WhatsApp');
            });
          }, delayMs);
        }
      }
    });
  };

  await connect();

  return {
    stop: async () => {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (activeSocket) {
        activeSocket.end(new Error('Bot detenido por señal del sistema'));
        activeSocket = null;
      }
    },
  };
}
