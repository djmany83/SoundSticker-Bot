import type { CommandContext } from '../types/index.js';

export async function handleHelpCommand(ctx: CommandContext): Promise<void> {
  const { maxDurationSeconds, maxVideoSizeMb, maxStickerSizeKb } = ctx.config;

  const text = [
    '🤖 *WhatsApp SoundSticker Bot — Ayuda*',
    '',
    '📌 *Cómo usarlo:*',
    '1. Envía o reenvía un vídeo en este chat.',
    '2. Responde (cita) a ese vídeo con uno de los siguientes comandos:',
    '',
    '🔊 `.s -stickersound//` — Convierte el vídeo citado en un *sticker animado con sonido*.',
    '✂️ `.s -stickersound// -trim` — Igual, recortando automáticamente si dura más del límite.',
    '🎞️ `.s` — Convierte el vídeo citado en un *sticker animado sin sonido*.',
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
