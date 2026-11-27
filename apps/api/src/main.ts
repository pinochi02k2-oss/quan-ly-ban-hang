import 'reflect-metadata';
import { startTracing } from './shared/infrastructure/observability/tracing';
startTracing('lsc-api'); // before Nest and pg load, so instrumentation can patch them

import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadConfig } from './config';
import { buildOpenApiDocument } from './shared/interface/openapi';

async function bootstrap() {
  const config = loadConfig();
  const app = configureApp(await NestFactory.create(AppModule.register(config), { bufferLogs: true, rawBody: true }));
  if (config.NODE_ENV !== 'production') {
    SwaggerModule.setup('docs', app, buildOpenApiDocument(app)); // Swagger UI: dev/staging only
  }
  await app.listen(config.PORT);
}

void bootstrap();
