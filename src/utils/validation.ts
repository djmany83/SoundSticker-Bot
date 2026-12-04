import fs from 'node:fs/promises';
import { BotError, type ParsedCommand, type VideoProbeMetadata } from '../types/index.js';

/**
 * Parsea el texto de un mensaje y determina si corresponde a un comando válido del bot.
 *
 * Comandos soportados:
 * - `.ss` / `.sonido` / `.s -stickersound//` (opcionalmente con `-trim` o `--trim`)
 * - `.s` (opcionalmente con `-trim` o `--trim`)
 * - `.help`
 * - `.ping`
 * - `.info`
 */
export function parseCommand(rawText: string | null | undefined): ParsedCommand | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('.')) return null;

  const lower = trimmed.toLowerCase();

  if (lower === '.help' || lower.startsWith('.help ')) {
    return { name: 'help', raw: trimmed, trimRequested: false };
  }

  if (lower === '.ping' || lower.startsWith('.ping ')) {
    return { name: 'ping', raw: trimmed, trimRequested: false };
  }

  if (lower === '.info' || lower.startsWith('.info ')) {
    return { name: 'info', raw: trimmed, trimRequested: false };
  }

  const allowedTrimFlags = new Set(['-trim', '--trim', '-recortar']);

  // Alias cortos para sticker con sonido: `.ss` y `.sonido`
  if (
    lower === '.ss' ||
    lower.startsWith('.ss ') ||
    lower === '.sonido' ||
    lower.startsWith('.sonido ')
  ) {
    const firstSpace = trimmed.indexOf(' ');
    const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();
    const lowerTokens = rest.length > 0 ? rest.split(/\s+/).map((t) => t.toLowerCase()) : [];

    if (lowerTokens.every((t) => allowedTrimFlags.has(t))) {
      return {
        name: 'sticker-sound',
        raw: trimmed,
        trimRequested: lowerTokens.length > 0,
      };
    }
    return null;
  }

  if (lower === '.s' || lower.startsWith('.s ')) {
    const rest = trimmed.slice(2).trim();
    const tokens = rest.length > 0 ? rest.split(/\s+/) : [];
    const lowerTokens = tokens.map((t) => t.toLowerCase());

    const isSoundSticker = lowerTokens.includes('-stickersound//');
    const trimRequested = lowerTokens.some((t) => allowedTrimFlags.has(t));

    if (isSoundSticker) {
      return { name: 'sticker-sound', raw: trimmed, trimRequested };
    }

    // Solo aceptar `.s` sin argumentos desconocidos (o con -trim)
    if (lowerTokens.every((t) => allowedTrimFlags.has(t))) {
      return { name: 'sticker', raw: trimmed, trimRequested };
    }
  }

  return null;
}

/**
 * Comprueba la firma binaria (magic bytes) del archivo descargado para garantizar
 * que corresponde a un contenedor de vídeo soportado antes de invocar FFmpeg.
 */
export async function validateVideoFileSignature(filePath: string): Promise<void> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const header = Buffer.alloc(32);
    const { bytesRead } = await handle.read(header, 0, 32, 0);

    if (bytesRead < 12) {
      throw new BotError(
        'INCOMPATIBLE_FORMAT',
        '❌ Formato de vídeo incompatible o archivo dañado.',
        `Archivo demasiado pequeño (${bytesRead} bytes)`
      );
    }

    const isMp4OrMovOr3gp = header.subarray(4, 8).toString('ascii') === 'ftyp';
    const isWebmOrMkv =
      header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
    const isAvi =
      header.subarray(0, 4).toString('ascii') === 'RIFF' &&
      header.subarray(8, 12).toString('ascii') === 'AVI ';
    const isOgg = header.subarray(0, 4).toString('ascii') === 'OggS';
    const isMpegTs = header[0] === 0x47;
    const isFlv = header.subarray(0, 3).toString('ascii') === 'FLV';

    if (!isMp4OrMovOr3gp && !isWebmOrMkv && !isAvi && !isOgg && !isMpegTs && !isFlv) {
      throw new BotError(
        'INCOMPATIBLE_FORMAT',
        '❌ Formato de vídeo incompatible. Envía un vídeo MP4, MOV, WebM o MKV válido.',
        `Firma binaria no reconocida: ${header.subarray(0, 12).toString('hex')}`
      );
    }
  } finally {
    await handle?.close();
  }
}

export function validateVideoSize(sizeBytes: number, maxSizeBytes: number): void {
  if (sizeBytes <= 0) {
    throw new BotError(
      'DOWNLOAD_FAILED',
      '❌ No se pudo descargar el vídeo (archivo vacío).',
      'Tamaño de vídeo <= 0'
    );
  }

  if (sizeBytes > maxSizeBytes) {
    const maxMb = (maxSizeBytes / (1024 * 1024)).toFixed(1);
    const actualMb = (sizeBytes / (1024 * 1024)).toFixed(1);
    throw new BotError(
      'VIDEO_TOO_LARGE',
      `❌ El vídeo supera el tamaño máximo permitido (${actualMb} MB / límite: ${maxMb} MB).`,
      `Video size ${sizeBytes} exceeds max ${maxSizeBytes}`
    );
  }
}

export interface DurationCheckResult {
  needsTrim: boolean;
  effectiveDurationSeconds: number;
}

export function validateVideoMetadata(
  meta: VideoProbeMetadata,
  options: {
    maxDurationSeconds: number;
    requireAudio: boolean;
    allowTrim: boolean;
    commandHint: string;
  }
): DurationCheckResult {
  if (!meta.videoCodec || meta.width <= 0 || meta.height <= 0) {
    throw new BotError(
      'INCOMPATIBLE_FORMAT',
      '❌ El archivo no contiene una pista de vídeo válida.',
      `Metadatos inválidos: codec=${meta.videoCodec}, ${meta.width}x${meta.height}`
    );
  }

  if (options.requireAudio && !meta.hasAudio) {
    throw new BotError(
      'NO_AUDIO_TRACK',
      '❌ El vídeo no contiene pista de audio. Usa `.s` si deseas crear un sticker animado sin sonido.',
      'El vídeo no tiene pista de audio'
    );
  }

  if (meta.durationSeconds <= 0) {
    throw new BotError(
      'INCOMPATIBLE_FORMAT',
      '❌ No se pudo determinar la duración del vídeo.',
      `Duración inválida: ${meta.durationSeconds}`
    );
  }

  if (meta.durationSeconds > options.maxDurationSeconds) {
    if (!options.allowTrim) {
      const actual = meta.durationSeconds.toFixed(1);
      throw new BotError(
        'VIDEO_TOO_LONG',
        `⚠️ El vídeo dura ${actual}s y el máximo permitido para stickers es de ${options.maxDurationSeconds}s.\n\n` +
          `Responde nuevamente al vídeo con:\n` +
          `\`${options.commandHint} -trim\`\n` +
          `para recortar automáticamente los primeros ${options.maxDurationSeconds} segundos.`,
        `Duration ${meta.durationSeconds}s exceeds ${options.maxDurationSeconds}s without trim`
      );
    }

    return {
      needsTrim: true,
      effectiveDurationSeconds: options.maxDurationSeconds,
    };
  }

  return {
    needsTrim: false,
    effectiveDurationSeconds: meta.durationSeconds,
  };
}

/**
 * Semáforo simple para limitar el número de conversiones FFmpeg simultáneas
 * y evitar saturar CPU/RAM.
 */
export class ConcurrencyLimiter {
  private active = 0;

  constructor(private readonly maxConcurrent: number) {}

  public get activeCount(): number {
    return this.active;
  }

  public tryAcquire(): boolean {
    if (this.active >= this.maxConcurrent) {
      return false;
    }
    this.active += 1;
    return true;
  }

  public release(): void {
    if (this.active > 0) {
      this.active -= 1;
    }
  }

  public async run<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.tryAcquire()) {
      throw new BotError(
        'CONCURRENCY_LIMIT_REACHED',
        '⏳ El bot está procesando otros vídeos ahora mismo. Inténtalo de nuevo en unos segundos.',
        `Concurrency limit reached (${this.active}/${this.maxConcurrent})`
      );
    }

    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}
