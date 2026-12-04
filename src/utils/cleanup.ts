import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from 'pino';

/**
 * Crea un directorio aislado por trabajo dentro de `baseTempDir`.
 * Permite limpiar todos los archivos intermedios en una sola operación segura.
 */
export async function createJobWorkDir(baseTempDir: string, prefix = 'job'): Promise<string> {
  await fs.mkdir(baseTempDir, { recursive: true });
  const uniqueId = `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const jobDir = path.join(baseTempDir, uniqueId);
  await fs.mkdir(jobDir, { recursive: true });
  return jobDir;
}

/**
 * Elimina de forma segura un archivo o directorio temporal sin lanzar excepciones
 * que puedan bloquear el flujo del bot.
 */
export async function safeRemovePath(targetPath: string, logger?: Logger): Promise<void> {
  try {
    await fs.rm(targetPath, { recursive: true, force: true });
  } catch (err) {
    logger?.warn({ err, targetPath }, 'No se pudo eliminar el recurso temporal');
  }
}

/**
 * Elimina directorios temporales huérfanos más antiguos que `maxAgeMs`
 * (por ejemplo, si el contenedor se reinició en mitad de una conversión).
 */
export async function cleanupStaleTempDirs(
  baseTempDir: string,
  maxAgeMs = 30 * 60 * 1000,
  logger?: Logger
): Promise<number> {
  let removedCount = 0;

  try {
    await fs.mkdir(baseTempDir, { recursive: true });
    const entries = await fs.readdir(baseTempDir, { withFileTypes: true });
    const now = Date.now();

    for (const entry of entries) {
      if (entry.name === '.heartbeat') continue;
      const fullPath = path.join(baseTempDir, entry.name);
      try {
        const stat = await fs.stat(fullPath);
        if (now - stat.mtimeMs > maxAgeMs) {
          await fs.rm(fullPath, { recursive: true, force: true });
          removedCount += 1;
        }
      } catch (err) {
        logger?.warn({ err, fullPath }, 'Error inspeccionando temporal huérfano');
      }
    }
  } catch (err) {
    logger?.warn({ err, baseTempDir }, 'Error limpiando directorio temporal base');
  }

  return removedCount;
}
