import { Test } from '@nestjs/testing';
import { VideoProcessingProcessor } from './video-processing/video-processing.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the queue processor', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(
      module.get(VideoProcessingProcessor, { strict: false }),
    ).toBeInstanceOf(VideoProcessingProcessor);
    await module.close();
  });
});
