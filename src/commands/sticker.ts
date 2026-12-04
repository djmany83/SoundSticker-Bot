import path from 'node:path';
import { BotError, type CommandContext } from '../types/index.js';
import { downloadQuotedVideo } from '../media/downloader.js';
import { probeVideo } from '../media/probe.js';
import { convertVideoToAnimatedSticker } from '../media/sticker-converter.js';
import { createJobWorkDir, safeRemovePath } from '../utils/cleanup.js';
import { ConcurrencyLimiter, validateVideoMetadata } from '../utils/validation.js';
import { extractQuotedVideo } from '../whatsapp/messages.js';

export async function handleStickerCommand(
  ctx: CommandContext,
  limiter: ConcurrencyLimiter
): Promise<void> {
  const quotedVideo = extractQuotedVideo(ctx.message);

  await limiter.run(async () => {
    ctx.stats.activeJobs = limiter.activeCount;
    const workDir = await createJobWorkDir(ctx.config.tempDir, 'sticker');

    try {
      await ctx.replyText('🎬 Procesando tu vídeo...');

      const downloaded = await downloadQuotedVideo(
        ctx.sock,
        quotedVideo,
        workDir,
        ctx.config.maxVideoSizeBytes,
        ctx.logger
      );

      const metadata = await probeVideo(downloaded.filePath, ctx.config.ffprobePath);

      const allowTrim = ctx.command.trimRequested || ctx.config.autoTrimLongVideos;
      const durationCheck = validateVideoMetadata(metadata, {
        maxDurationSeconds: ctx.config.maxDurationSeconds,
        requireAudio: false,
        allowTrim,
        commandHint: '.s',
      });

      const stickerPath = path.join(workDir, 'sticker.webp');
      const sticker = await convertVideoToAnimatedSticker({
        inputPath: downloaded.filePath,
        outputPath: stickerPath,
        maxDurationSeconds: durationCheck.effectiveDurationSeconds,
        maxSizeBytes: ctx.config.maxStickerSizeBytes,
        dimension: ctx.config.stickerDimension,
        fps: ctx.config.stickerFps,
        packName: ctx.config.stickerPackName,
        authorName: ctx.config.stickerAuthorName,
        ffmpegPath: ctx.config.ffmpegPath,
      });

      try {
        await ctx.sock.sendMessage(
          ctx.chatJid,
          {
            sticker: sticker.buffer,
          },
          { quoted: ctx.message }
        );
      } catch (sendErr) {
        throw new BotError(
          'SEND_FAILED',
          '❌ Error al enviar el sticker por WhatsApp.',
          sendErr instanceof Error ? sendErr.message : String(sendErr),
          sendErr
        );
      }

      ctx.stats.totalProcessed += 1;
      ctx.stats.totalSilentStickers += 1;

      const trimNote = durationCheck.needsTrim
        ? `\n✂️ Vídeo recortado automáticamente a ${ctx.config.maxDurationSeconds}s.`
        : '';

      await ctx.replyText(`✅ ¡Tu sticker animado está listo!${trimNote}`);
    } catch (err) {
      ctx.stats.totalErrors += 1;
      if (err instanceof BotError) {
        throw err;
      }
      throw new BotError(
        'UNKNOWN_ERROR',
        '❌ No se pudo convertir el vídeo. Comprueba que el archivo cumple los requisitos.',
        err instanceof Error ? err.message : String(err),
        err
      );
    } finally {
      await safeRemovePath(workDir, ctx.logger);
      ctx.stats.activeJobs = Math.max(0, limiter.activeCount - 1);
    }
  });
}
