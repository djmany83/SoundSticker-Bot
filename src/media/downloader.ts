import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { downloadMediaMessage, type WASocket } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import { BotError, type QuotedVideoInfo } from '../types/index.js';
import { validateVideoFileSignature, validateVideoSize } from '../utils/validation.js';

function getNumericFileLength(fileLength: unknown): number | null {
  if (typeof fileLength === 'number' && Number.isFinite(fileLength)) {
    return fileLength;
  }
  if (typeof fileLength === 'bigint') {
    return Number(fileLength);
  }
  if (fileLength && typeof fileLength === 'object' && 'toNumber' in fileLength) {
    const candidate = (fileLength as { toNumber: () => number }).toNumber();
    return Number.isFinite(candidate) ? candidate : null;
  }
  return null;
}

/**
 * Descarga de forma segura el vídeo citado a un archivo temporal dentro de `workDir`,
 * aplicando el límite máximo de tamaño antes y durante la descarga, y validando la firma binaria.
 */
export async function downloadQuotedVideo(
  sock: WASocket,
  quoted: QuotedVideoInfo,
  workDir: string,
  maxSizeBytes: number,
  logger: Logger
): Promise<{ filePath: string; sizeBytes: number }> {
  const declaredLength = getNumericFileLength(quoted.videoMessage.fileLength);
  if (declaredLength !== null && declaredLength > maxSizeBytes) {
    validateVideoSize(declaredLength, maxSizeBytes);
  }

  const outputPath = path.join(workDir, 'input.mp4');

  let stream: Readable;
  try {
    stream = (await downloadMediaMessage(
      quoted.syntheticMessage,
      'stream',
      {},
      {
        logger: logger as unknown as Parameters<typeof downloadMediaMessage>[3] extends infer T
          ? T extends { logger: infer L }
            ? L
            : never
          : never,
        reuploadRequest: sock.updateMediaMessage,
      }
    )) as Readable;
  } catch (err) {
    throw new BotError(
      'DOWNLOAD_FAILED',
      '❌ No se pudo descargar el vídeo original desde WhatsApp. Intenta reenviarlo.',
      `Error en downloadMediaMessage: ${err instanceof Error ? err.message : String(err)}`,
      err
    );
  }

  let writtenBytes = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const writeStream = fs.createWriteStream(outputPath);

      const abortWithError = (err: Error) => {
        stream.destroy();
        writeStream.destroy();
        reject(err);
      };

      stream.on('data', (chunk: Buffer) => {
        writtenBytes += chunk.length;
        if (writtenBytes > maxSizeBytes) {
          const maxMb = (maxSizeBytes / (1024 * 1024)).toFixed(1);
          abortWithError(
            new BotError(
              'VIDEO_TOO_LARGE',
              `❌ El vídeo supera el tamaño máximo permitido (${maxMb} MB).`,
              `Stream exceeded maxSizeBytes (${writtenBytes} > ${maxSizeBytes})`
            )
          );
        }
      });

      stream.on('error', (err) => {
        abortWithError(
          new BotError(
            'DOWNLOAD_FAILED',
            '❌ Error al descargar el contenido multimedia.',
            `Stream error: ${err.message}`,
            err
          )
        );
      });

      writeStream.on('error', (err) => {
        abortWithError(
          new BotError(
            'DOWNLOAD_FAILED',
            '❌ Error al guardar el archivo temporal de descarga.',
            `Write error: ${err.message}`,
            err
          )
        );
      });

      writeStream.on('finish', () => resolve());
      stream.pipe(writeStream);
    });

    validateVideoSize(writtenBytes, maxSizeBytes);
    await validateVideoFileSignature(outputPath);

    return { filePath: outputPath, sizeBytes: writtenBytes };
  } catch (err) {
    await fsPromises.rm(outputPath, { force: true }).catch(() => undefined);
    throw err;
  }
}
