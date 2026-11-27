import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp, swaggerEnabled } from './bootstrap';
import { assertSecureConfig, isProd } from './common/security';

async function bootstrap() {
  // Fail-fast: σε production δεν ξεκινάμε με αδύναμο JWT_SECRET ή χωρίς CORS_ORIGIN.
  assertSecureConfig();
  if (!isProd() && (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('change-me'))) {
    console.warn('⚠️  JWT_SECRET is not set to a real secret. Fine for local dev — the API refuses to start like this with NODE_ENV=production.');
  }
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  const port = Number(process.env.PORT) || 3000;
  await app.listen(port);
  console.log(`API:     http://localhost:${port}/api/v1`);
  if (swaggerEnabled()) console.log(`Swagger: http://localhost:${port}/api/docs`);
}
bootstrap().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
