const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export const VIDEO_UPLOAD = {
  MAX_SIZE_BYTES: 10 * GIB,
  PART_SIZE_BYTES: 64 * MIB,
  MAX_PARTS_PER_REQUEST: 100,
  PART_URL_TTL_SECONDS: 60 * 60,
  MAX_FILENAME_LENGTH: 255,
  MAX_TITLE_LENGTH: 100,
} as const;

export const VIDEO_CONTENT_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
] as const;

export const VIDEO_DELIVERY = {
  // Longer than any single viewing session, so playback does not expire midway.
  URL_TTL_SECONDS: 6 * 60 * 60,
  THUMBNAIL_CONTENT_TYPE: 'image/jpeg',
} as const;

/** Overrides the global limit, which is sized for auth endpoints. */
export const VIDEO_THROTTLE = {
  default: { limit: 120, ttl: 60_000 },
} as const;

export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const VIDEO_PROCESS_JOB = 'video.process';

export const VIDEO_PROCESSING_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: true,
  removeOnFail: { count: 1_000 },
} as const;

export const ENQUEUE_TIMEOUT_MS = 5_000;

export const videoStorageKeys = {
  original: (videoId: string) => `videos/${videoId}/original`,
  thumbnail: (videoId: string) => `videos/${videoId}/thumbnail.jpg`,
};
