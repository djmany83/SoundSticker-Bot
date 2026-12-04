import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractOriginalAudio } from '../../src/media/audio-extractor.js';
import { checkFfmpegAvailable, runBinary } from '../../src/media/ffmpeg.js';
import { parseFrameRate, probeVideo } from '../../src/media/probe.js';
import {
  buildStickerVideoFilter,
  buildWhatsAppStickerExif,
  convertVideoToAnimatedSticker,
  injectExifIntoWebp,
} from '../../src/media/sticker-converter.js';
import { createJobWorkDir, safeRemovePath } from '../../src/utils/cleanup.js';

describe('Utilidades multimedia', () => {
  it('parsea framerates fraccionarios y decimales', () => {
    expect(parseFrameRate('30000/1001')).toBeCloseTo(29.97, 2);
    expect(parseFrameRate('24/1')).toBe(24);
    expect(parseFrameRate('0/0')).toBe(0);
    expect(parseFrameRate(undefined)).toBe(0);
  });

  it('construye filtro de vídeo manteniendo relación de aspecto 512x512', () => {
    const vf = buildStickerVideoFilter(512, 15);
    expect(vf).toContain('fps=15');
    expect(vf).toContain('scale=512:512:force_original_aspect_ratio=decrease');
    expect(vf).toContain('pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000');
  });

  it('inyecta chunk EXIF válido en un contenedor RIFF WEBP con VP8X', () => {
    // WebP VP8X mínimo válido (12 bytes RIFF/WEBP + 18 bytes VP8X)
    const fakeWebp = Buffer.alloc(30);
    fakeWebp.write('RIFF', 0, 'ascii');
    fakeWebp.writeUInt32LE(22, 4);
    fakeWebp.write('WEBP', 8, 'ascii');
    fakeWebp.write('VP8X', 12, 'ascii');
    fakeWebp.writeUInt32LE(10, 16);
    fakeWebp[20] = 0x02; // flag ANIM

    const exif = buildWhatsAppStickerExif('Mi Pack', 'BotAutor', ['🔊']);
    const result = injectExifIntoWebp(fakeWebp, exif);

    // Verificar flag EXIF (0x08) activado junto con ANIM (0x02)
    expect((result[20] ?? 0) & 0x0a).toBe(0x0a);
    // Verificar chunk EXIF presente y tamaño RIFF consistente
    expect(result.includes(Buffer.from('EXIF', 'ascii'))).toBe(true);
    expect(result.includes(Buffer.from('Mi Pack', 'utf8'))).toBe(true);
    expect(result.readUInt32LE(4)).toBe(result.length - 8);
  });

  it('convierte un vídeo real sintetizado con FFmpeg a WebP animado + OGG/Opus', async () => {
    const ffmpegBin = process.env.FFMPEG_PATH || 'ffmpeg';
    const ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe';

    let ffmpegOk = false;
    try {
      await checkFfmpegAvailable(ffmpegBin, ffprobeBin);
      const encoders = await runBinary(ffmpegBin, ['-encoders']);
      const formats = await runBinary(ffmpegBin, ['-formats']);
      ffmpegOk =
        encoders.stdout.includes('libwebp') &&
        encoders.stdout.includes('libopus') &&
        formats.stdout.includes('lavfi');
    } catch {
      ffmpegOk = false;
    }

    if (!ffmpegOk) {
      // Si el FFmpeg local no está disponible o es una compilación sin libwebp/lavfi,
      // omitimos la prueba local (en el contenedor Docker se incluye FFmpeg completo).
      return;
    }

    const workDir = await createJobWorkDir(os.tmpdir(), 'test-ffmpeg');
    try {
      const sampleVideo = path.join(workDir, 'sample.mp4');
      const outputWebp = path.join(workDir, 'sticker.webp');
      const outputOgg = path.join(workDir, 'audio.ogg');

      // Generar un vídeo MP4 de prueba de 2 segundos con tono de audio real (440 Hz)
      await runBinary(ffmpegBin, [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=2:size=320x240:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        sampleVideo,
      ]);

      const meta = await probeVideo(sampleVideo, ffprobeBin);
      expect(meta.hasAudio).toBe(true);
      expect(meta.width).toBe(320);
      expect(meta.height).toBe(240);
      expect(meta.durationSeconds).toBeGreaterThan(1.5);

      const sticker = await convertVideoToAnimatedSticker({
        inputPath: sampleVideo,
        outputPath: outputWebp,
        maxDurationSeconds: 2,
        maxSizeBytes: 500 * 1024,
        dimension: 512,
        fps: 15,
        packName: 'SoundSticker Test',
        authorName: 'Vitest',
        ffmpegPath: ffmpegBin,
      });

      expect(sticker.buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(sticker.buffer.subarray(8, 12).toString('ascii')).toBe('WEBP');
      expect(sticker.sizeBytes).toBeLessThanOrEqual(500 * 1024);

      const audio = await extractOriginalAudio({
        inputPath: sampleVideo,
        outputPath: outputOgg,
        maxDurationSeconds: 2,
        ffmpegPath: ffmpegBin,
      });

      expect(audio.buffer.subarray(0, 4).toString('ascii')).toBe('OggS');
      expect(audio.mimetype).toBe('audio/ogg; codecs=opus');
      expect(audio.sizeBytes).toBeGreaterThan(100);
      expect(audio.waveform.length).toBe(64);
    } finally {
      await safeRemovePath(workDir);
    }
  });
});
