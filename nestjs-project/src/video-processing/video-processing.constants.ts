const MIB = 1024 * 1024;

/**
 * Uploads are untrusted input. Without these lists, a playlist disguised as a
 * video makes FFmpeg read local files or call internal services.
 */
export const FFMPEG_INPUT_GUARDS = [
  '-protocol_whitelist',
  'http,https,tcp,tls',
  '-format_whitelist',
  'mov,matroska',
] as const;

export const PROBE_LIMITS = {
  timeoutMs: 60_000,
  maxOutputBytes: 5 * MIB,
} as const;

export const FRAME_LIMITS = {
  timeoutMs: 120_000,
  maxOutputBytes: 20 * MIB,
} as const;

export const THUMBNAIL_MAX_WIDTH = 1280;
/** Skips the black frames many videos open with. */
export const THUMBNAIL_POSITION = 0.1;

export const SOURCE_URL_TTL_SECONDS = 60 * 60;
