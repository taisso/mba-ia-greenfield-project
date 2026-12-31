import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { Channel } from '../../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { createChannelWithUser } from '../../src/test/factories';

export interface E2eApp {
  app: INestApplication<App>;
  dataSource: DataSource;
  clearThrottler: () => void;
  /** Creates a confirmed user with a channel and signs an access token. */
  signIn: () => Promise<{ token: string; channel: Channel }>;
}

/** Boots AppModule with the same global pipes and filters as main.ts. */
export async function createE2eApp(): Promise<E2eApp> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  const dataSource = app.get(DataSource);
  const throttler = app.get<ThrottlerStorageService>(ThrottlerStorage);

  return {
    app,
    dataSource,
    clearThrottler: () => throttler.storage.clear(),
    signIn: async () => {
      const channel = await createChannelWithUser(dataSource);
      const token = await app
        .get(JwtService)
        .signAsync({ sub: channel.user_id, email: 'user@example.com' });
      return { token, channel };
    },
  };
}
