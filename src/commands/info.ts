import type { CommandContext } from '../types/index.js';

export async function handleInfoCommand(ctx: CommandContext): Promise<void> {
  const { config, stats } = ctx;
  const uptimeMinutes = Math.floor((Date.now() - stats.startedAt.getTime()) / 60_000);

  const text = [
    'ℹ️ *WhatsApp SoundSticker Bot — Información*',
    '',
    `• *Motor:* Node.js ${process.version} + Baileys + FFmpeg`,
    `• *Protocolo SoundSticker:* Protobuf nativo (Field 134 → StickerMessage.26 AudioMessage)`,
    `• *Dimensiones de sticker:* ${config.stickerDimension}x${config.stickerDimension} px (${config.stickerFps} FPS máx.)`,
    `• *Límites:* ${config.maxVideoSizeMb} MB máx. | ${config.maxDurationSeconds}s máx. | ${config.maxStickerSizeKb} KB WebP`,
    `• *Conversiones simultáneas:* ${stats.activeJobs}/${config.maxConcurrentJobs}`,
    '',
    '📊 *Estadísticas de esta sesión:*',
    `• Tiempo activo: ${uptimeMinutes} min`,
    `• Stickers con sonido creados: ${stats.totalSoundStickers}`,
    `• Stickers sin sonido creados: ${stats.totalSilentStickers}`,
    `• Errores controlados: ${stats.totalErrors}`,
  ].join('\n');

  await ctx.replyText(text);
}
