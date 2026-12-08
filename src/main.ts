import 'reflect-metadata';
import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { BookingsModule } from './bookings/bookings.module';
import { Database, DatabaseModule } from './database';
import { ServicesModule } from './services/services.module';
import { WorkflowsModule } from './workflows/workflows.module';

@Controller('health')
class HealthController {
  constructor(private readonly database: Database) {}

  @Get()
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.database.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException('Database unavailable');
    }
    return { status: 'ok' };
  }
}

@Module({ imports: [DatabaseModule, AuthModule, ServicesModule, BookingsModule, WorkflowsModule], controllers: [HealthController] })
class AppModule {}

async function bootstrap(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required');
  }

  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  const origins = process.env.CORS_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean);
  if (origins?.length) {
    for (const origin of origins) {
      const url = new URL(origin);
      if (!['http:', 'https:'].includes(url.protocol) || origin !== url.origin) {
        throw new Error('CORS_ORIGINS must contain comma-separated HTTP origins without paths');
      }
    }
    app.enableCors({ origin: origins, allowedHeaders: ['Authorization', 'Content-Type'] });
  }
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
