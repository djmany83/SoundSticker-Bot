import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import {
  BotError,
  type AudioExtractionOptions,
  type AudioExtractionResult,
} from '../types/index.js';
import { runBinary } from './ffmpeg.js';

/**
 * Reduce un buffer PCM mono s16le a `bars` barras de volumen (0–100)
 * para el campo `waveform` de `AudioMessage` en WhatsApp.
 */
export function waveformFromPcm(pcm: Buffer, bars = 64): Uint8Array {
  const samples = Math.floor(pcm.length / 2);
  const levels = new Array<number>(bars).fill(0);
  if (samples === 0) return Uint8Array.from(levels);

  const perBar = Math.max(1, Math.floor(samples / bars));
  for (let bar = 0; bar < bars; bar += 1) {
    const from = bar * perBar;
    const to = Math.min(samples, from + perBar);
    let sum = 0;
    for (let i = from; i < to; i += 1) {
      sum += Math.abs(pcm.readInt16LE(i * 2));
    }
    levels[bar] = to > from ? sum / (to - from) : 0;
  }

  const peak = Math.max(...levels) || 1;
  return Uint8Array.from(levels.map((v) => Math.round((v / peak) * 100)));
}

/**
 * Decodifica el audio a PCM 8 kHz mono y calcula el waveform de 64 barras.
 */
export function computeAudioWaveform(
  audioPath: string,
  ffmpegPath = 'ffmpeg',
  bars = 64
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      ['-v', 'error', '-i', audioPath, '-vn', '-f', 's16le', '-ac', '1', '-ar', '8000', '-'],
      { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code !== 0) {
        // Fallback seguro si no se pudo calcular waveform
        resolve(new Uint8Array(bars));
        return;
      }
      resolve(waveformFromPcm(Buffer.concat(chunks), bars));
    });
  });
}

/**
 * Extrae la pista de audio original del vídeo en 2 etapas (PCM 48 kHz limpio → OGG/Opus)
 * para reiniciar timestamps a 0 y garantizar compatibilidad total con el reproductor de WhatsApp.
 */
export async function extractOriginalAudio(
  options: AudioExtractionOptions
): Promise<AudioExtractionResult> {
  const durationStr = options.maxDurationSeconds.toFixed(3);
  const wavPath = `${options.outputPath}.wav`;

  try {
    // Etapa 1: Decodificar a PCM s16le mono 48 kHz con timestamps limpios desde 0
    await runBinary(
      options.ffmpegPath,
      [
        '-y',
        '-i',
        options.inputPath,
        '-vn',
        '-map',
        '0:a:0',
        '-af',
        `aresample=48000:first_pts=0,apad=whole_dur=${durationStr}`,
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        '-t',
        durationStr,
        wavPath,
      ],
      { timeoutMs: 30_000 }
    );

    // Etapa 2: Codificar PCM limpio a OGG/Opus mono 32 kbps sin metadatos residuales
    await runBinary(
      options.ffmpegPath,
      [
        '-y',
        '-i',
        wavPath,
        '-c:a',
        'libopus',
        '-b:a',
        '32k',
        '-map_metadata',
        '-1',
        '-f',
        'ogg',
        options.outputPath,
      ],
      { timeoutMs: 30_000 }
    );
  } finally {
    await fs.rm(wavPath, { force: true }).catch(() => undefined);
  }

  const buffer = await fs.readFile(options.outputPath);
  if (buffer.length < 32) {
    throw new BotError(
      'STICKER_GENERATION_FAILED',
      '❌ No se pudo extraer una pista de audio válida del vídeo.',
      `Audio extraído demasiado pequeño (${buffer.length} bytes)`
    );
  }

  const waveform = await computeAudioWaveform(options.outputPath, options.ffmpegPath);

  return {
    outputPath: options.outputPath,
    buffer,
    sizeBytes: buffer.length,
    durationSeconds: options.maxDurationSeconds,
    mimetype: 'audio/ogg; codecs=opus',
    waveform,
  };
}
