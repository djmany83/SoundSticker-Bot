import { spawn } from 'node:child_process';
import { BotError } from '../types/index.js';

export interface ProcessExecutionOptions {
  timeoutMs?: number;
  cwd?: string;
}

export interface ProcessExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Ejecuta un binario externo (ffmpeg / ffprobe) de forma segura mediante `spawn`
 * con arreglo de argumentos explícito y `shell: false` (sin concatenación de comandos).
 */
export function runBinary(
  binaryPath: string,
  args: string[],
  options: ProcessExecutionOptions = {}
): Promise<ProcessExecutionResult> {
  const timeoutMs = options.timeoutMs ?? 60_000;

  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, args, {
      shell: false,
      windowsHide: true,
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(
        new BotError(
          'FFMPEG_FAILED',
          '❌ El procesamiento multimedia tardó demasiado tiempo y fue cancelado.',
          `Proceso ${binaryPath} excedió timeout de ${timeoutMs}ms`
        )
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new BotError(
          'FFMPEG_FAILED',
          '❌ Error interno al ejecutar FFmpeg.',
          `No se pudo iniciar ${binaryPath}: ${err.message}`,
          err
        )
      );
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const exitCode = code ?? -1;

      if (exitCode !== 0) {
        reject(
          new BotError(
            'FFMPEG_FAILED',
            '❌ Error de FFmpeg al procesar el vídeo.',
            `${binaryPath} finalizó con código ${exitCode}: ${stderr.slice(-800)}`
          )
        );
        return;
      }

      resolve({ stdout, stderr, exitCode });
    });
  });
}

/**
 * Verifica al arrancar que FFmpeg y FFprobe están instalados y accesibles.
 */
export async function checkFfmpegAvailable(
  ffmpegPath: string,
  ffprobePath: string
): Promise<{ ffmpegVersion: string; ffprobeVersion: string }> {
  const [ffmpegRes, ffprobeRes] = await Promise.all([
    runBinary(ffmpegPath, ['-version'], { timeoutMs: 10_000 }),
    runBinary(ffprobePath, ['-version'], { timeoutMs: 10_000 }),
  ]);

  const ffmpegVersion = ffmpegRes.stdout.split(/\r?\n/)[0]?.trim() || 'ffmpeg';
  const ffprobeVersion = ffprobeRes.stdout.split(/\r?\n/)[0]?.trim() || 'ffprobe';

  return { ffmpegVersion, ffprobeVersion };
}
