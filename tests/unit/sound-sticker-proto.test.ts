import { proto } from '@whiskeysockets/baileys';
import { describe, expect, it } from 'vitest';
import {
  attachSoundStickerAudio,
  decodeSoundStickerMessageBytes,
  detachSoundStickerAudio,
  encodeSoundStickerMessageBytes,
  installSoundStickerProtoPatch,
} from '../../src/media/sound-sticker.js';

describe('Protocolo Protobuf de Sound Sticker (StickerMessage.26 -> AudioMessage)', () => {
  const sampleSticker: proto.Message.IStickerMessage = {
    url: 'https://mmg.whatsapp.net/v/t62.15575-24/sample-sticker.enc',
    directPath: '/v/t62.15575-24/sample-sticker.enc',
    mediaKey: new Uint8Array(32).fill(1),
    fileSha256: new Uint8Array(32).fill(2),
    fileEncSha256: new Uint8Array(32).fill(3),
    mimetype: 'image/webp',
    width: 512,
    height: 512,
    fileLength: 123456,
    isAnimated: true,
  };

  const sampleAudio: proto.Message.IAudioMessage = {
    url: 'https://mmg.whatsapp.net/v/t62.7114-24/sample-audio.enc',
    directPath: '/v/t62.7114-24/sample-audio.enc',
    mediaKey: new Uint8Array(32).fill(4),
    fileSha256: new Uint8Array(32).fill(5),
    fileEncSha256: new Uint8Array(32).fill(6),
    mimetype: 'audio/ogg; codecs=opus',
    fileLength: 24567,
    seconds: 4,
    ptt: true,
    waveform: new Uint8Array(64).fill(50),
  };

  it('codifica y decodifica StickerMessage (field 26) con AudioMessage embebido en field 26', () => {
    const encoded = encodeSoundStickerMessageBytes(sampleSticker, sampleAudio);
    const decoded = decodeSoundStickerMessageBytes(encoded);

    expect(decoded.hasStickerField26).toBe(true);
    expect(decoded.stickerMessage).not.toBeNull();
    expect(decoded.audioMessage).not.toBeNull();

    expect(decoded.stickerMessage?.url).toBe(sampleSticker.url);
    expect(decoded.stickerMessage?.width).toBe(512);
    expect(decoded.stickerMessage?.height).toBe(512);
    expect(decoded.stickerMessage?.isAnimated).toBe(true);

    expect(decoded.audioMessage?.url).toBe(sampleAudio.url);
    expect(decoded.audioMessage?.mimetype).toBe('audio/ogg; codecs=opus');
    expect(decoded.audioMessage?.seconds).toBe(4);
    expect(decoded.audioMessage?.ptt).toBe(true);
    expect(decoded.audioMessage?.waveform?.length).toBe(64);
  });

  it('parchea StickerMessage.encode solo para stickers registrados por fileSha256', () => {
    installSoundStickerProtoPatch();

    // 1. Sticker NO registrado no debe llevar campo 26
    const silentSticker: proto.Message.IStickerMessage = {
      ...sampleSticker,
      fileSha256: new Uint8Array(32).fill(99),
    };
    const silentBytes = proto.Message.encode({ stickerMessage: silentSticker }).finish();
    const silentDecoded = decodeSoundStickerMessageBytes(silentBytes);
    expect(silentDecoded.hasStickerField26).toBe(true);
    expect(silentDecoded.audioMessage).toBeNull();

    // 2. Sticker registrado por fileSha256 debe incluir AudioMessage incluso en múltiples codificaciones
    const sha = new Uint8Array(32).fill(42);
    const soundSticker: proto.Message.IStickerMessage = {
      ...sampleSticker,
      fileSha256: sha,
    };
    attachSoundStickerAudio(sha, sampleAudio);

    try {
      const encoded1 = proto.Message.encode({ stickerMessage: soundSticker }).finish();
      const encoded2 = proto.Message.encode({ stickerMessage: soundSticker }).finish();

      expect(decodeSoundStickerMessageBytes(encoded1).audioMessage?.ptt).toBe(true);
      expect(decodeSoundStickerMessageBytes(encoded2).audioMessage?.seconds).toBe(4);
    } finally {
      detachSoundStickerAudio(sha);
    }
  });
});
