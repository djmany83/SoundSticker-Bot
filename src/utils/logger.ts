import pino, { type Logger } from 'pino';

/**
 * Enmascara números de teléfono y JIDs de WhatsApp para no registrar
 * identificadores personales completos en los logs.
 *
 * Ejemplos:
 * - "34612345678@s.whatsapp.net" -> "346****78@s.whatsapp.net"
 * - "120363041234567890@g.us"    -> "1203****90@g.us"
 * - "+34612345678"               -> "+346****78"
 */
export function maskPhoneNumber(value: string): string {
  if (!value) return 'unknown';

  const atIndex = value.indexOf('@');
  if (atIndex !== -1) {
    const localPart = value.slice(0, atIndex);
    const domainPart = value.slice(atIndex);
    const colonIndex = localPart.indexOf(':');
    const numberPart = colonIndex !== -1 ? localPart.slice(0, colonIndex) : localPart;
    return `${maskDigits(numberPart)}${domainPart}`;
  }

  return maskDigits(value);
}

function maskDigits(raw: string): string {
  if (raw.length <= 4) return '****';
  const prefixLen = Math.min(3, Math.floor(raw.length / 3));
  const suffixLen = 2;
  return `${raw.slice(0, prefixLen)}****${raw.slice(-suffixLen)}`;
}

/**
 * Sanitiza cualquier cadena libre que pueda contener JIDs o teléfonos largos.
 */
export function sanitizeLogString(input: string): string {
  return input
    .replace(/\b(\d{6,18})(@[a-z.]+)\b/gi, (_, digits: string, domain: string) => {
      return `${maskDigits(digits)}${domain}`;
    })
    .replace(/(?<!\w)(\+?\d{8,15})(?!\w)/g, (match: string) => maskDigits(match));
}

export function createLogger(level = 'info'): Logger {
  return pino({
    level,
    base: { service: 'whatsapp-soundsticker-bot' },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level(label) {
        return { level: label };
      },
    },
    serializers: {
      err: pino.stdSerializers.err,
      chatJid: (val: unknown) => (typeof val === 'string' ? maskPhoneNumber(val) : val),
      senderJid: (val: unknown) => (typeof val === 'string' ? maskPhoneNumber(val) : val),
      jid: (val: unknown) => (typeof val === 'string' ? maskPhoneNumber(val) : val),
    },
  });
}
