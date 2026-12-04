import type { Logger } from 'pino';
import type { WAMessage, WASocket, proto } from '@whiskeysockets/baileys';

export type AuthMethod = 'qr' | 'pairing';

export type SoundStickerProtocolMode = 'native_proto';

export interface AppConfig {
  logLevel: string;
  authDir: string;
  tempDir: string;
  authMethod: AuthMethod;
  pairingPhoneNumber: string;
  maxVideoSizeMb: number;
  maxVideoSizeBytes: number;
  maxDurationSeconds: number;
  maxStickerSizeKb: number;
  maxStickerSizeBytes: number;
  stickerFps: number;
  stickerDimension: number;
  autoTrimLongVideos: boolean;
  maxConcurrentJobs: number;
  ffmpegPath: string;
  ffprobePath: string;
  stickerPackName: string;
  stickerAuthorName: string;
  soundStickerProtocolMode: SoundStickerProtocolMode;
}

export interface VideoProbeMetadata {
  durationSeconds: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  fps: number;
  sizeBytes: number;
  formatName: string;
}

export type BotErrorCode =
  | 'NO_QUOTED_MESSAGE'
  | 'QUOTED_NOT_VIDEO'
  | 'VIDEO_TOO_LARGE'
  | 'VIDEO_TOO_LONG'
  | 'NO_AUDIO_TRACK'
  | 'INCOMPATIBLE_FORMAT'
  | 'DOWNLOAD_FAILED'
  | 'FFMPEG_FAILED'
  | 'STICKER_GENERATION_FAILED'
  | 'SEND_FAILED'
  | 'CONCURRENCY_LIMIT_REACHED'
  | 'UNKNOWN_ERROR';

export class BotError extends Error {
  public readonly code: BotErrorCode;
  public readonly userMessage: string;
  public readonly cause?: unknown;

  constructor(code: BotErrorCode, userMessage: string, technicalMessage?: string, cause?: unknown) {
    super(technicalMessage ?? userMessage);
    this.name = 'BotError';
    this.code = code;
    this.userMessage = userMessage;
    this.cause = cause;
  }
}

export interface StickerConversionOptions {
  inputPath: string;
  outputPath: string;
  maxDurationSeconds: number;
  maxSizeBytes: number;
  dimension: number;
  fps: number;
  packName: string;
  authorName: string;
  ffmpegPath: string;
}

export interface StickerConversionResult {
  outputPath: string;
  buffer: Buffer;
  sizeBytes: number;
  durationSeconds: number;
  width: number;
  height: number;
  fpsUsed: number;
  qualityUsed: number;
}

export interface AudioExtractionOptions {
  inputPath: string;
  outputPath: string;
  maxDurationSeconds: number;
  ffmpegPath: string;
}

export interface AudioExtractionResult {
  outputPath: string;
  buffer: Buffer;
  sizeBytes: number;
  durationSeconds: number;
  mimetype: 'audio/ogg; codecs=opus';
  waveform: Uint8Array;
}

export interface SoundStickerAssets {
  sticker: StickerConversionResult;
  audio: AudioExtractionResult;
  durationSeconds: number;
  wasTrimmed: boolean;
}

export interface QuotedVideoInfo {
  stanzaId: string;
  participant?: string;
  videoMessage: proto.Message.IVideoMessage;
  quotedMessage: proto.IMessage;
  syntheticMessage: WAMessage;
}

export interface ParsedCommand {
  name: 'sticker-sound' | 'sticker' | 'help' | 'ping' | 'info';
  raw: string;
  trimRequested: boolean;
}

export interface BotStats {
  startedAt: Date;
  totalProcessed: number;
  totalSoundStickers: number;
  totalSilentStickers: number;
  totalErrors: number;
  activeJobs: number;
}

export interface CommandContext {
  sock: WASocket;
  message: WAMessage;
  chatJid: string;
  senderJid: string;
  text: string;
  command: ParsedCommand;
  config: AppConfig;
  logger: Logger;
  stats: BotStats;
  replyText: (text: string) => Promise<void>;
}
