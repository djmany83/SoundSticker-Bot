import path from 'node:path';
import dotenv from 'dotenv';
import type { AppConfig, AuthMethod, SoundStickerProtocolMode } from '../types/index.js';

dotenv.config();

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

function parsePositiveFloat(raw: string | undefined, fallback: number, min = 0.5): number {
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'si', 'sí'].includes(normalized)) return true;
  if (['false', '0', 'no'].includes(normalized)) return false;
  return fallback;
}

function parseAuthMethod(raw: string | undefined): AuthMethod {
  return raw?.trim().toLowerCase() === 'pairing' ? 'pairing' : 'qr';
}

function parseProtocolMode(_raw: string | undefined): SoundStickerProtocolMode {
  return 'native_proto';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const maxVideoSizeMb = parsePositiveInt(env.MAX_VIDEO_SIZE_MB, 20, 1);
  const maxStickerSizeKb = parsePositiveInt(env.MAX_STICKER_SIZE_KB, 500, 100);
  const authMethod = parseAuthMethod(env.AUTH_METHOD);
  const pairingPhoneNumber = (env.PAIRING_PHONE_NUMBER ?? '').replace(/[^\d]/g, '');

  if (authMethod === 'pairing' && pairingPhoneNumber.length < 8) {
    throw new Error(
      'AUTH_METHOD=pairing requiere PAIRING_PHONE_NUMBER con formato internacional sin "+" (ej: 34612345678).'
    );
  }

  return {
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    authDir: path.resolve(env.AUTH_DIR?.trim() || './auth_info'),
    tempDir: path.resolve(env.TEMP_DIR?.trim() || './tmp'),
    authMethod,
    pairingPhoneNumber,
    maxVideoSizeMb,
    maxVideoSizeBytes: maxVideoSizeMb * 1024 * 1024,
    maxDurationSeconds: parsePositiveFloat(env.MAX_DURATION_SECONDS, 10, 1),
    maxStickerSizeKb,
    maxStickerSizeBytes: maxStickerSizeKb * 1024,
    stickerFps: parsePositiveInt(env.STICKER_FPS, 15, 5),
    stickerDimension: parsePositiveInt(env.STICKER_DIMENSION, 512, 128),
    autoTrimLongVideos: parseBoolean(env.AUTO_TRIM_LONG_VIDEOS, false),
    maxConcurrentJobs: parsePositiveInt(env.MAX_CONCURRENT_JOBS, 2, 1),
    ffmpegPath: env.FFMPEG_PATH?.trim() || 'ffmpeg',
    ffprobePath: env.FFPROBE_PATH?.trim() || 'ffprobe',
    stickerPackName: env.STICKER_PACK_NAME?.trim() || 'SoundSticker Bot',
    stickerAuthorName: env.STICKER_AUTHOR_NAME?.trim() || 'SoundSticker',
    soundStickerProtocolMode: parseProtocolMode(env.SOUND_STICKER_PROTOCOL_MODE),
  };
}
