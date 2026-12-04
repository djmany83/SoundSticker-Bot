import fs from 'node:fs/promises';
import { BotError, type VideoProbeMetadata } from '../types/index.js';
import { runBinary } from './ffmpeg.js';

interface FFprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
}

interface FFprobeFormat {
  duration?: string;
  size?: string;
  format_name?: string;
}

interface FFprobeOutput {
  streams?: FFprobeStream[];
  format?: FFprobeFormat;
}

export function parseFrameRate(raw?: string): number {
  if (!raw || raw === '0/0') return 0;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number.parseFloat(parts[0] ?? '0');
    const den = Number.parseFloat(parts[1] ?? '1');
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return num / den;
    }
  }
  const single = Number.parseFloat(raw);
  return Number.isFinite(single) ? single : 0;
}

/**
 * Analiza un archivo multimedia con FFprobe para obtener duración, resolución,
 * códecs de vídeo/audio, FPS y tamaño real.
 */
export async function probeVideo(
  filePath: string,
  ffprobePath = 'ffprobe'
): Promise<VideoProbeMetadata> {
  const result = await runBinary(
    ffprobePath,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeoutMs: 20_000 }
  );

  let parsed: FFprobeOutput;
  try {
    parsed = JSON.parse(result.stdout) as FFprobeOutput;
  } catch (err) {
    throw new BotError(
      'INCOMPATIBLE_FORMAT',
      '❌ No se pudieron leer los metadatos del vídeo.',
      'Salida JSON inválida de ffprobe',
      err
    );
  }

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    throw new BotError(
      'INCOMPATIBLE_FORMAT',
      '❌ El archivo no contiene una pista de vídeo compatible.',
      'ffprobe no encontró ningún stream de tipo video'
    );
  }

  const durationRaw = parsed.format?.duration ?? videoStream.duration ?? '0';
  const durationSeconds = Number.parseFloat(durationRaw);
  const fps = parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate);

  let sizeBytes = Number.parseInt(parsed.format?.size ?? '0', 10);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    const stat = await fs.stat(filePath);
    sizeBytes = stat.size;
  }

  return {
    durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : 0,
    width: videoStream.width ?? 0,
    height: videoStream.height ?? 0,
    videoCodec: videoStream.codec_name ?? '',
    audioCodec: audioStream?.codec_name ?? null,
    hasAudio: Boolean(audioStream),
    fps: Number.isFinite(fps) ? fps : 0,
    sizeBytes,
    formatName: parsed.format?.format_name ?? 'unknown',
  };
}
