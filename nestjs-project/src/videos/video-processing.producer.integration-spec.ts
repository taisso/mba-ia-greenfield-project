import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { ProcessingUnavailableException } from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import {
  VideoProcessingProducer,
  type VideoProcessJobData,
} from './video-processing.producer';
import {
  ENQUEUE_TIMEOUT_MS,
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
} from './videos.constants';

describe('VideoProcessingProducer (integration)', () => {
  const { host, port, prefix } = queueConfig();
  let queue: Queue<VideoProcessJobData>;
  let producer: VideoProcessingProducer;

  beforeAll(() => {
    queue = new Queue(VIDEO_PROCESSING_QUEUE, {
      connection: { host, port },
      prefix,
    });
    producer = new VideoProcessingProducer(queue);
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it('should publish the video id with the retry policy', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const [job] = await queue.getJobs(['waiting']);
    expect(job.id).toBe(videoId);
    expect(job.name).toBe(VIDEO_PROCESS_JOB);
    expect(job.data).toEqual({ videoId });
    expect(job.opts).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential' },
    });
  });

  it('should keep a single job when the same video is enqueued twice', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    expect(await queue.getWaitingCount()).toBe(1);
  });

  it(
    'should fail quickly when Redis is unreachable',
    async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const offline = new Queue<VideoProcessJobData>(VIDEO_PROCESSING_QUEUE, {
        connection: { host, port: 1 },
        prefix,
      });
      offline.on('error', () => undefined);

      await expect(
        new VideoProcessingProducer(offline).enqueue(randomUUID()),
      ).rejects.toThrow(ProcessingUnavailableException);

      await offline.close();
    },
    ENQUEUE_TIMEOUT_MS + 5_000,
  );
});
