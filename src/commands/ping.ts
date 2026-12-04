import type { CommandContext } from '../types/index.js';

export async function handlePingCommand(ctx: CommandContext): Promise<void> {
  const uptimeSeconds = Math.floor((Date.now() - ctx.stats.startedAt.getTime()) / 1000);
  const hours = Math.floor(uptimeSeconds / 3600);
  const minutes = Math.floor((uptimeSeconds % 3600) / 60);
  const seconds = uptimeSeconds % 60;

  await ctx.replyText(
    `🏓 *¡Pong!* El bot está en línea.\n⏱️ Tiempo activo: ${hours}h ${minutes}m ${seconds}s`
  );
}
