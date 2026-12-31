import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../video-processing/process-runner';

const picture = (seconds: number, size: string) => [
  ...['-f', 'lavfi', '-i', `testsrc2=s=${size}:r=30:d=${seconds}`],
];
const sound = (seconds: number) => ['-f', 'lavfi', '-i', `sine=d=${seconds}`];

/** Encodes to a file, because headers are only complete in a seekable output. */
async function encode(extension: string, args: string[]): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'streamtube-media-'));
  try {
    const file = join(directory, `out.${extension}`);
    await runProcess('ffmpeg', ['-v', 'error', ...args, file], {
      timeoutMs: 30_000,
      maxOutputBytes: 1024,
    });
    return await readFile(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function generateMp4({
  seconds = 2,
  size = '640x360',
  videoArgs = [] as string[],
} = {}): Promise<Buffer> {
  return encode('mp4', [
    ...picture(seconds, size),
    ...sound(seconds),
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
    ...videoArgs,
    ...['-c:a', 'aac'],
  ]);
}

export function generateWebm({ seconds = 2 } = {}): Promise<Buffer> {
  return encode('webm', [...picture(seconds, '320x240'), '-c:v', 'libvpx']);
}

export function generateAudioOnlyMp4({ seconds = 2 } = {}): Promise<Buffer> {
  return encode('mp4', [...sound(seconds), '-c:a', 'aac']);
}
