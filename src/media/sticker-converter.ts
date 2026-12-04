import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  BotError,
  type StickerConversionOptions,
  type StickerConversionResult,
} from '../types/index.js';
import { runBinary } from './ffmpeg.js';

/**
 * Construye el payload EXIF de WhatsApp para metadatos de pack/autor del sticker.
 */
export function buildWhatsAppStickerExif(
  packName: string,
  authorName: string,
  emojis: string[] = ['🔊']
): Buffer {
  const metadata = {
    'sticker-pack-id': crypto.randomUUID(),
    'sticker-pack-name': packName,
    'sticker-pack-publisher': authorName,
    emojis,
  };

  const jsonBuffer = Buffer.from(JSON.stringify(metadata), 'utf8');

  // Cabecera TIFF little-endian estándar requerida por WhatsApp para EXIF en WebP
  const exifHeader = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, // "II*\0" (TIFF LE)
    0x08, 0x00, 0x00, 0x00, // Offset al primer IFD
    0x01, 0x00,             // 1 entrada IFD
    0x41, 0x57,             // Tag 0x5741 (WhatsApp)
    0x07, 0x00,             // Tipo UNDEFINED
    0x00, 0x00, 0x00, 0x00, // Longitud del JSON (se rellena abajo)
    0x16, 0x00, 0x00, 0x00, // Offset del payload JSON (22 bytes)
  ]);

  exifHeader.writeUInt32LE(jsonBuffer.length, 14);
  return Buffer.concat([exifHeader, jsonBuffer]);
}

/**
 * Inserta el chunk EXIF dentro de un WebP animado (contenedor RIFF WEBP con VP8X)
 * sin dependencias externas. Si el WebP ya tiene VP8X, activa el bit EXIF (0x08)
 * y añade el chunk EXIF al final actualizando el tamaño RIFF.
 */
export function injectExifIntoWebp(webpBuffer: Buffer, exifPayload: Buffer): Buffer {
  if (
    webpBuffer.length < 16 ||
    webpBuffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    webpBuffer.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return webpBuffer;
  }

  const firstChunkFourCC = webpBuffer.subarray(12, 16).toString('ascii');
  if (firstChunkFourCC !== 'VP8X' || webpBuffer.length < 30) {
    // Si no es un WebP extendido (VP8X), devolvemos el WebP intacto para no corromperlo
    return webpBuffer;
  }

  const paddedExif =
    exifPayload.length % 2 === 1
      ? Buffer.concat([exifPayload, Buffer.from([0x00])])
      : exifPayload;

  const exifChunkHeader = Buffer.alloc(8);
  exifChunkHeader.write('EXIF', 0, 'ascii');
  exifChunkHeader.writeUInt32LE(exifPayload.length, 4);

  const combined = Buffer.concat([webpBuffer, exifChunkHeader, paddedExif]);

  // Activar el flag EXIF (bit 3 => 0x08) en el byte de flags de VP8X (offset 20)
  combined[20] = (combined[20] ?? 0) | 0x08;

  // Actualizar el tamaño total del contenedor RIFF (total - 8 bytes)
  combined.writeUInt32LE(combined.length - 8, 4);
  return combined;
}

export function buildStickerVideoFilter(dimension: number, fps: number): string {
  return [
    `fps=${fps}`,
    `scale=${dimension}:${dimension}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${dimension}:${dimension}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
    'format=rgba',
  ].join(',');
}

/**
 * Convierte un vídeo en un WebP animado 512x512 compatible con WhatsApp,
 * reduciendo progresivamente calidad y FPS si el archivo excede `maxSizeBytes` (500 KB).
 */
export async function convertVideoToAnimatedSticker(
  options: StickerConversionOptions
): Promise<StickerConversionResult> {
  const attempts: Array<{ fps: number; quality: number }> = [
    { fps: options.fps, quality: 72 },
    { fps: options.fps, quality: 55 },
    { fps: Math.max(10, options.fps - 3), quality: 42 },
    { fps: Math.max(8, options.fps - 5), quality: 30 },
    { fps: 8, quality: 20 },
  ];

  let lastBuffer: Buffer | null = null;
  let lastMeta = { fps: options.fps, quality: 72 };

  for (const attempt of attempts) {
    const vf = buildStickerVideoFilter(options.dimension, attempt.fps);

    const args = [
      '-y',
      '-i',
      options.inputPath,
      '-t',
      options.maxDurationSeconds.toFixed(3),
      '-an',
      '-vf',
      vf,
      '-vcodec',
      'libwebp',
      '-lossless',
      '0',
      '-compression_level',
      '6',
      '-q:v',
      String(attempt.quality),
      '-loop',
      '0',
      '-preset',
      'default',
      '-fps_mode',
      'passthrough',
      options.outputPath,
    ];

    await runBinary(options.ffmpegPath, args, { timeoutMs: 60_000 });

    const rawBuffer = await fs.readFile(options.outputPath);
    const exif = buildWhatsAppStickerExif(options.packName, options.authorName);
    const finalBuffer = injectExifIntoWebp(rawBuffer, exif);

    lastBuffer = finalBuffer;
    lastMeta = attempt;

    if (finalBuffer.length <= options.maxSizeBytes) {
      await fs.writeFile(options.outputPath, finalBuffer);
      return {
        outputPath: options.outputPath,
        buffer: finalBuffer,
        sizeBytes: finalBuffer.length,
        durationSeconds: options.maxDurationSeconds,
        width: options.dimension,
        height: options.dimension,
        fpsUsed: attempt.fps,
        qualityUsed: attempt.quality,
      };
    }
  }

  const finalKb = lastBuffer ? (lastBuffer.length / 1024).toFixed(0) : '?';
  const maxKb = (options.maxSizeBytes / 1024).toFixed(0);
  throw new BotError(
    'STICKER_GENERATION_FAILED',
    `❌ El sticker animado superó el límite de WhatsApp (${finalKb} KB / máximo ${maxKb} KB). Intenta con un vídeo más corto.`,
    `Animated WebP exceeded ${options.maxSizeBytes} bytes even at quality=${lastMeta.quality}, fps=${lastMeta.fps}`
  );
}
