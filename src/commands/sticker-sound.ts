import { BotError, type CommandContext } from '../types/index.js';
import { downloadQuotedVideo } from '../media/downloader.js';
import { probeVideo } from '../media/probe.js';
import { buildSoundStickerAssets, sendSoundSticker } from '../media/sound-sticker.js';
import { createJobWorkDir, safeRemovePath } from '../utils/cleanup.js';
import { ConcurrencyLimiter, validateVideoMetadata } from '../utils/validation.js';
import { extractQuotedVideo } from '../whatsapp/messages.js';

export async function handleStickerSoundCommand(
  ctx: CommandContext,
  limiter: ConcurrencyLimiter
): Promise<void> {
  const quotedVideo = extractQuotedVideo(ctx.message);

  await limiter.run(async () => {
    ctx.stats.activeJobs = limiter.activeCount;
    const workDir = await createJobWorkDir(ctx.config.tempDir, 'soundsticker');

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
        requireAudio: true,
        allowTrim,
        commandHint: '.s -stickersound//',
      });

      const assets = await buildSoundStickerAssets(
        downloaded.filePath,
        workDir,
        metadata,
        durationCheck.effectiveDurationSeconds,
        durationCheck.needsTrim,
        ctx.config
      );

      await sendSoundSticker(ctx.sock, ctx.chatJid, assets, ctx.message, ctx.logger);

      ctx.stats.totalProcessed += 1;
      ctx.stats.totalSoundStickers += 1;

      const trimNote = assets.wasTrimmed
        ? `\n✂️ Vídeo recortado automáticamente a ${ctx.config.maxDurationSeconds}s.`
        : '';

      await ctx.replyText(`✅ ¡Tu sticker con sonido está listo!${trimNote}`);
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
