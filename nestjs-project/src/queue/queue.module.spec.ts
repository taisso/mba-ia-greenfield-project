import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import { QueueModule } from './queue.module';

describe('QueueModule', () => {
  it('should give registered queues the configured connection and prefix', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
        BullModule.registerQueue({ name: 'any' }),
      ],
    }).compile();

    const queue = module.get<Queue>(getQueueToken('any'));

    expect(queue.opts.prefix).toBe(queueConfig().prefix);
    expect(queue.opts.connection).toMatchObject({ host: queueConfig().host });
    await module.close();
  });
});
