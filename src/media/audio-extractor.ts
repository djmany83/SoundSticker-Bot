import fs from 'node:fs/promises';
import {
  BotError,
  type AudioExtractionOptions,
  type AudioExtractionResult,
} from '../types/index.js';
import { runBinary } from './ffmpeg.js';

/**
 * Extrae la pista de audio original del vídeo sin alterarla ni reemplazarla,
 * codificándola en OGG/Opus mono a 48 kHz sincronizada con la duración exacta del sticker.
 */
export async function extractOriginalAudio(
  options: AudioExtractionOptions
): Promise<AudioExtractionResult> {
  const args = [
    '-y',
    '-i',
    options.inputPath,
    '-t',
    options.maxDurationSeconds.toFixed(3),
    '-vn',
    '-map',
    '0:a:0',
    '-c:a',
    'libopus',
    '-b:a',
    '48k',
    '-vbr',
    'on',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-application',
    'audio',
    '-f',
    'ogg',
    options.outputPath,
  ];

  await runBinary(options.ffmpegPath, args, { timeoutMs: 30_000 });

  const buffer = await fs.readFile(options.outputPath);
  if (buffer.length < 32) {
    throw new BotError(
      'STICKER_GENERATION_FAILED',
      '❌ No se pudo extraer una pista de audio válida del vídeo.',
      `Audio extraído demasiado pequeño (${buffer.length} bytes)`
    );
  }

  return {
    outputPath: options.outputPath,
    buffer,
    sizeBytes: buffer.length,
    durationSeconds: options.maxDurationSeconds,
    mimetype: 'audio/ogg; codecs=opus',
  };
}
