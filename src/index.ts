import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config/environment.js';
import { checkFfmpegAvailable } from './media/ffmpeg.js';
import type { BotStats } from './types/index.js';
import { cleanupStaleTempDirs } from './utils/cleanup.js';
import { createLogger } from './utils/logger.js';
import { startWhatsAppConnection } from './whatsapp/connection.js';

async function touchHeartbeat(tempDir: string): Promise<void> {
  try {
    await fs.mkdir(tempDir, { recursive: true });
    await fs.writeFile(path.join(tempDir, '.heartbeat'), String(Date.now()), 'utf8');
  } catch {
    // No bloquear el bot si falla el archivo de heartbeat
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  logger.info(
    {
      nodeVersion: process.version,
      maxVideoSizeMb: config.maxVideoSizeMb,
      maxDurationSeconds: config.maxDurationSeconds,
      maxStickerSizeKb: config.maxStickerSizeKb,
      maxConcurrentJobs: config.maxConcurrentJobs,
      authMethod: config.authMethod,
    },
    'Iniciando WhatsApp SoundSticker Bot'
  );

  // Verificar que FFmpeg y FFprobe están disponibles antes de abrir la conexión
  const { ffmpegVersion, ffprobeVersion } = await checkFfmpegAvailable(
    config.ffmpegPath,
    config.ffprobePath
  );
  logger.info({ ffmpegVersion, ffprobeVersion }, 'FFmpeg y FFprobe verificados');

  // Limpiar temporales huérfanos de ejecuciones anteriores
  const cleaned = await cleanupStaleTempDirs(config.tempDir, 0, logger);
  if (cleaned > 0) {
    logger.info({ cleaned }, 'Directorios temporales huérfanos eliminados al arrancar');
  }

  // Heartbeat para Docker/Dokploy HEALTHCHECK cada 30s
  await touchHeartbeat(config.tempDir);
  const heartbeatInterval = setInterval(() => {
    void touchHeartbeat(config.tempDir);
  }, 30_000);
  heartbeatInterval.unref();

  // Limpieza periódica defensiva cada 15 minutos
  const cleanupInterval = setInterval(() => {
    void cleanupStaleTempDirs(config.tempDir, 15 * 60 * 1000, logger);
  }, 15 * 60 * 1000);
  cleanupInterval.unref();

  const stats: BotStats = {
    startedAt: new Date(),
    totalProcessed: 0,
    totalSoundStickers: 0,
    totalSilentStickers: 0,
    totalErrors: 0,
    activeJobs: 0,
  };

  const controller = await startWhatsAppConnection(config, logger, stats);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Señal de apagado recibida, cerrando bot limpiamente...');
    clearInterval(heartbeatInterval);
    clearInterval(cleanupInterval);
    await controller.stop();
    await cleanupStaleTempDirs(config.tempDir, 0, logger);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Promesa rechazada no capturada');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Excepción no capturada');
  });
}

void main().catch((err) => {
  console.error('Error fatal al iniciar WhatsApp SoundSticker Bot:', err);
  process.exit(1);
});
