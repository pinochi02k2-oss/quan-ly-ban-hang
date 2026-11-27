import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadConfig } from './config';

async function bootstrap() {
  const config = loadConfig();
  const app = configureApp(await NestFactory.create(AppModule.register(config)));
  await app.listen(config.PORT);
  console.log(`API listening on http://localhost:${config.PORT}`);
}

void bootstrap();
