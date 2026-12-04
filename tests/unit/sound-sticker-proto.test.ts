import { proto } from '@whiskeysockets/baileys';
import { describe, expect, it } from 'vitest';
import {
  attachSoundStickerAudio,
  decodeSoundStickerMessageBytes,
  encodeSoundStickerMessageBytes,
  installSoundStickerProtoPatch,
} from '../../src/media/sound-sticker.js';

describe('Protocolo Protobuf de Sound Sticker (Field 134 -> 1 -> 26 -> 26)', () => {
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
    ptt: false,
    streamingSidecar: new Uint8Array(16).fill(7),
  };

  it('codifica y decodifica la jerarquía completa Field 134 -> FutureProof -> StickerMessage -> AudioMessage (Field 26)', () => {
    const encoded = encodeSoundStickerMessageBytes(sampleSticker, sampleAudio);
    const decoded = decodeSoundStickerMessageBytes(encoded);

    expect(decoded.hasWrapperField134).toBe(true);
    expect(decoded.stickerMessage).not.toBeNull();
    expect(decoded.audioMessage).not.toBeNull();

    expect(decoded.stickerMessage?.url).toBe(sampleSticker.url);
    expect(decoded.stickerMessage?.width).toBe(512);
    expect(decoded.stickerMessage?.height).toBe(512);
    expect(decoded.stickerMessage?.isAnimated).toBe(true);

    expect(decoded.audioMessage?.url).toBe(sampleAudio.url);
    expect(decoded.audioMessage?.mimetype).toBe('audio/ogg; codecs=opus');
    expect(decoded.audioMessage?.seconds).toBe(4);
    expect(decoded.audioMessage?.ptt).toBe(false);
    expect(Buffer.from(decoded.audioMessage?.streamingSidecar ?? [])).toEqual(
      Buffer.from(sampleAudio.streamingSidecar ?? [])
    );
  });

  it('parchea proto.Message.encode solo para mensajes registrados sin alterar mensajes normales', () => {
    installSoundStickerProtoPatch();

    // 1. Mensaje normal de texto no debe verse alterado
    const normalBytes = proto.Message.encode({ conversation: 'Hola WhatsApp' }).finish();
    const normalDecoded = proto.Message.decode(normalBytes);
    expect(normalDecoded.conversation).toBe('Hola WhatsApp');
    expect(decodeSoundStickerMessageBytes(normalBytes).hasWrapperField134).toBe(false);

    // 2. Mensaje registrado como Sound Sticker debe emitir Field 134 -> 1 -> 26 -> 26
    const soundMsg = attachSoundStickerAudio({ stickerMessage: sampleSticker }, sampleAudio);
    const soundBytes = proto.Message.encode(soundMsg).finish();
    const inspected = decodeSoundStickerMessageBytes(soundBytes);

    expect(inspected.hasWrapperField134).toBe(true);
    expect(inspected.stickerMessage?.mimetype).toBe('image/webp');
    expect(inspected.audioMessage?.mimetype).toBe('audio/ogg; codecs=opus');
    expect(inspected.audioMessage?.seconds).toBe(4);
  });
});
