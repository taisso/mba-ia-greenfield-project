import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

/** Entry point of the video worker: consumes the queue, serves no HTTP. */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // On SIGTERM, waits for the current job before closing the connections.
  app.enableShutdownHooks();
  new Logger('VideoWorker').log('Waiting for videos to process');
}
void bootstrap();
