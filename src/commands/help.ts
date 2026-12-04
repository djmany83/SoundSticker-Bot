import type { CommandContext } from '../types/index.js';

export async function handleHelpCommand(ctx: CommandContext): Promise<void> {
  const { maxDurationSeconds, maxVideoSizeMb, maxStickerSizeKb } = ctx.config;

  const text = [
    '🤖 *WhatsApp SoundSticker Bot — Ayuda*',
    '',
    '📌 *Cómo usarlo (2 formas fáciles):*',
    '• *Opción rápida:* envía un vídeo escribiendo `.ss` (con sonido) o `.s` (sin sonido) en el comentario.',
    '• *Respondiendo:* cita un vídeo ya enviado con cualquiera de estos comandos:',
    '',
    '🔊 `.ss` *(o `.sonido` / `.s -stickersound//`)* — Convierte el vídeo en un *sticker animado con sonido*.',
    '✂️ `.ss -trim` — Igual, recortando automáticamente si dura más del límite.',
    '🎞️ `.s` — Convierte el vídeo en un *sticker animado sin sonido*.',
    '✂️ `.s -trim` — Sticker sin sonido recortando si supera el límite.',
    '🏓 `.ping` — Comprueba si el bot está activo.',
    'ℹ️ `.info` — Muestra información y estado del bot.',
    '❓ `.help` — Muestra este mensaje de ayuda.',
    '',
    '📏 *Requisitos del vídeo:*',
    `• Tamaño máximo de entrada: *${maxVideoSizeMb} MB*`,
    `• Duración máxima recomendada: *${maxDurationSeconds}s*`,
    `• Tamaño máximo del sticker WebP: *${maxStickerSizeKb} KB*`,
    '• Para stickers con sonido, el vídeo debe tener pista de audio original.',
    '',
    '🔒 *Privacidad:* los vídeos se procesan localmente y se eliminan inmediatamente al terminar.',
  ].join('\n');

  await ctx.replyText(text);
}
