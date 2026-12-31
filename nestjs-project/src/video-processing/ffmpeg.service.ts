import { Injectable } from '@nestjs/common';
import type { VideoMetadata } from '../videos/entities/video.entity';
import { ProcessFailedError, runProcess } from './process-runner';
import {
  FFMPEG_INPUT_GUARDS,
  FRAME_LIMITS,
  PROBE_LIMITS,
  THUMBNAIL_MAX_WIDTH,
} from './video-processing.constants';

/** The file itself is the problem, so trying again cannot help. */
export class InvalidVideoFileError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'InvalidVideoFileError';
  }
}

const INVALID_FILE_MESSAGES = [
  'Invalid data found when processing input',
  'Format not on whitelist',
];

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  disposition?: { attached_pic?: number };
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

export interface ProbeResult {
  durationSeconds: number;
  metadata: VideoMetadata;
}

@Injectable()
export class FfmpegService {
  async probe(url: string): Promise<ProbeResult> {
    const output = await this.run(
      'ffprobe',
      [
        ...['-v', 'error', ...FFMPEG_INPUT_GUARDS],
        ...['-print_format', 'json', '-show_format', '-show_streams'],
        url,
      ],
      PROBE_LIMITS,
    );
    return this.parseProbe(JSON.parse(output.toString()) as ProbeOutput);
  }

  /** Returns a JPEG of the frame at `seconds`, at most 1280px wide. */
  async captureFrame(url: string, seconds: number): Promise<Buffer> {
    const frame = await this.extractFrame(url, seconds);
    if (frame.length > 0) return frame;

    // The declared duration may be longer than the actual picture.
    const firstFrame = await this.extractFrame(url, 0);
    if (firstFrame.length === 0) {
      throw new InvalidVideoFileError('No frame could be decoded');
    }
    return firstFrame;
  }

  private extractFrame(url: string, seconds: number): Promise<Buffer> {
    return this.run(
      'ffmpeg',
      [
        ...['-v', 'error', '-nostdin', ...FFMPEG_INPUT_GUARDS],
        ...['-ss', seconds.toFixed(3), '-i', url, '-frames:v', '1'],
        ...['-vf', `scale='min(${THUMBNAIL_MAX_WIDTH},iw)':-2`],
        ...['-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '3', 'pipe:1'],
      ],
      FRAME_LIMITS,
    );
  }

  private async run(
    command: string,
    args: string[],
    limits: { timeoutMs: number; maxOutputBytes: number },
  ): Promise<Buffer> {
    try {
      return await runProcess(command, args, limits);
    } catch (err) {
      const isInvalidFile =
        err instanceof ProcessFailedError &&
        INVALID_FILE_MESSAGES.some((message) => err.stderr.includes(message));
      if (isInvalidFile) throw new InvalidVideoFileError(err.message);
      throw err;
    }
  }

  private parseProbe({ streams = [], format = {} }: ProbeOutput): ProbeResult {
    const video = streams.find(
      (stream) =>
        stream.codec_type === 'video' && !stream.disposition?.attached_pic,
    );
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    const durationSeconds = Number(format.duration);

    if (!video?.width || !video.height) {
      throw new InvalidVideoFileError('The file has no video stream');
    }
    if (!(durationSeconds > 0)) {
      throw new InvalidVideoFileError('The video has no duration');
    }

    return {
      durationSeconds,
      metadata: {
        width: video.width,
        height: video.height,
        video_codec: video.codec_name ?? 'unknown',
        audio_codec: audio?.codec_name ?? null,
        container: format.format_name ?? 'unknown',
        bit_rate: Number(format.bit_rate) || null,
        frame_rate: this.parseFrameRate(video.avg_frame_rate),
      },
    };
  }

  /** FFprobe reports rates as fractions, such as `30000/1001`. */
  private parseFrameRate(fraction = ''): number | null {
    const [numerator, denominator] = fraction.split('/').map(Number);
    const rate = numerator / denominator;
    return Number.isFinite(rate) && rate > 0
      ? Math.round(rate * 100) / 100
      : null;
  }
}
