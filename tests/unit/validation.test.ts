import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BotError, type VideoProbeMetadata } from '../../src/types/index.js';
import { createJobWorkDir, safeRemovePath } from '../../src/utils/cleanup.js';
import { maskPhoneNumber, sanitizeLogString } from '../../src/utils/logger.js';
import {
  ConcurrencyLimiter,
  parseCommand,
  validateVideoFileSignature,
  validateVideoMetadata,
  validateVideoSize,
} from '../../src/utils/validation.js';

describe('parseCommand', () => {
  it('reconoce .ss, .sonido, .s -stickersound// y flag -trim', () => {
    expect(parseCommand('.ss')).toEqual({
      name: 'sticker-sound',
      raw: '.ss',
      trimRequested: false,
    });
    expect(parseCommand('.ss -trim')).toEqual({
      name: 'sticker-sound',
      raw: '.ss -trim',
      trimRequested: true,
    });
    expect(parseCommand('.sonido')).toEqual({
      name: 'sticker-sound',
      raw: '.sonido',
      trimRequested: false,
    });
    expect(parseCommand('.s -stickersound//')).toEqual({
      name: 'sticker-sound',
      raw: '.s -stickersound//',
      trimRequested: false,
    });
    expect(parseCommand('  .s   -stickersound//   -trim ')).toEqual({
      name: 'sticker-sound',
      raw: '.s   -stickersound//   -trim',
      trimRequested: true,
    });
  });

  it('reconoce .s, .help, .ping y .info', () => {
    expect(parseCommand('.s')?.name).toBe('sticker');
    expect(parseCommand('.s -trim')).toEqual({
      name: 'sticker',
      raw: '.s -trim',
      trimRequested: true,
    });
    expect(parseCommand('.help')?.name).toBe('help');
    expect(parseCommand('.ping')?.name).toBe('ping');
    expect(parseCommand('.info')?.name).toBe('info');
  });

  it('ignora mensajes normales o comandos desconocidos', () => {
    expect(parseCommand('hola mundo')).toBeNull();
    expect(parseCommand('.otro')).toBeNull();
    expect(parseCommand('.s -flagdesconocido')).toBeNull();
    expect(parseCommand('')).toBeNull();
  });
});

describe('Privacidad en logs (maskPhoneNumber / sanitizeLogString)', () => {
  it('enmascara JIDs y teléfonos completos', () => {
    expect(maskPhoneNumber('34612345678@s.whatsapp.net')).toBe('346****78@s.whatsapp.net');
    expect(maskPhoneNumber('34612345678:12@s.whatsapp.net')).toBe('346****78@s.whatsapp.net');
    expect(sanitizeLogString('Mensaje de 34612345678@s.whatsapp.net (+34612345678)')).not.toContain(
      '34612345678'
    );
  });
});

describe('Validación de vídeo y concurrencia', () => {
  it('valida tamaño de archivo correctamente', () => {
    expect(() => validateVideoSize(1024, 2048)).not.toThrow();
    expect(() => validateVideoSize(0, 2048)).toThrow(BotError);

    try {
      validateVideoSize(5000, 2048);
      expect.unreachable('Debía lanzar BotError VIDEO_TOO_LARGE');
    } catch (err) {
      expect(err).toBeInstanceOf(BotError);
      expect((err as BotError).code).toBe('VIDEO_TOO_LARGE');
      expect((err as BotError).userMessage).toMatch(/tamaño máximo/i);
    }
  });

  it('valida firmas binarias MP4/WebM y rechaza archivos inválidos', async () => {
    const workDir = await createJobWorkDir(os.tmpdir(), 'test-sig');
    try {
      const mp4Path = path.join(workDir, 'valid.mp4');
      await fs.writeFile(
        mp4Path,
        Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
      );
      await expect(validateVideoFileSignature(mp4Path)).resolves.toBeUndefined();

      const badPath = path.join(workDir, 'bad.bin');
      await fs.writeFile(badPath, Buffer.from('not-a-valid-video-header'));
      await expect(validateVideoFileSignature(badPath)).rejects.toThrow(BotError);
    } finally {
      await safeRemovePath(workDir);
    }
  });

  it('valida duración, audio obligatorio y ofrece recorte automático', () => {
    const baseMeta: VideoProbeMetadata = {
      durationSeconds: 14.5,
      width: 720,
      height: 1280,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
      fps: 30,
      sizeBytes: 1_500_000,
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    };

    // Sin -trim lanza VIDEO_TOO_LONG ofreciendo -trim
    try {
      validateVideoMetadata(baseMeta, {
        maxDurationSeconds: 10,
        requireAudio: true,
        allowTrim: false,
        commandHint: '.s -stickersound//',
      });
      expect.unreachable('Debía lanzar BotError VIDEO_TOO_LONG');
    } catch (err) {
      expect(err).toBeInstanceOf(BotError);
      expect((err as BotError).code).toBe('VIDEO_TOO_LONG');
      expect((err as BotError).userMessage).toMatch(/-trim/);
    }

    // Con -trim devuelve needsTrim=true y recorta a 10s
    expect(
      validateVideoMetadata(baseMeta, {
        maxDurationSeconds: 10,
        requireAudio: true,
        allowTrim: true,
        commandHint: '.s -stickersound//',
      })
    ).toEqual({ needsTrim: true, effectiveDurationSeconds: 10 });

    // Sin pista de audio falla para sound sticker
    expect(() =>
      validateVideoMetadata(
        { ...baseMeta, durationSeconds: 4, hasAudio: false, audioCodec: null },
        {
          maxDurationSeconds: 10,
          requireAudio: true,
          allowTrim: false,
          commandHint: '.s -stickersound//',
        }
      )
    ).toThrow(/pista de audio/i);
  });

  it('limita la concurrencia y libera el cupo incluso tras errores', async () => {
    const limiter = new ConcurrencyLimiter(1);

    let releaseFirst!: () => void;
    const firstJob = limiter.run(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve;
        })
    );

    try {
      await limiter.run(async () => 'second');
      expect.unreachable('Debía lanzar BotError CONCURRENCY_LIMIT_REACHED');
    } catch (err) {
      expect(err).toBeInstanceOf(BotError);
      expect((err as BotError).code).toBe('CONCURRENCY_LIMIT_REACHED');
      expect((err as BotError).userMessage).toMatch(/procesando otros vídeos/i);
    }

    releaseFirst();
    await firstJob;
    expect(limiter.activeCount).toBe(0);

    await expect(
      limiter.run(async () => {
        throw new Error('fallo controlado');
      })
    ).rejects.toThrow('fallo controlado');
    expect(limiter.activeCount).toBe(0);
  });
});
