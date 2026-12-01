// αυτο πρεπει να ειναι το πρωτο import αλιως οι decorators του nest δεν δουλευουν (το εψαχνα 2 ωρες)
import 'reflect-metadata';
// φορτωνει το .env αρχειο στο process.env για να εχουμε τα DATABASE_URL, JWT_SECRET κτλ
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp, swaggerEnabled } from './bootstrap';
import { assertSecureConfig, isProd } from './common/security';

// αυτη ειναι η κυρια συναρτηση που ξεκιναει ολο το api
// την καλουμε στο τελος του αρχειου
async function bootstrap() {
  // Fail-fast: σε production δεν ξεκινάμε με αδύναμο JWT_SECRET ή χωρίς CORS_ORIGIN.
  assertSecureConfig();
  // σε τοπικο dev απλα βγαζουμε προειδοποιηση και συνεχιζουμε, δεν σκαμε
  if (!isProd() && (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('change-me'))) {
    console.warn('⚠️  JWT_SECRET is not set to a real secret. Fine for local dev — the API refuses to start like this with NODE_ENV=production.');
  }
  // εδω φτιαχνετε το nest app απο το AppModule (που εχει μεσα ολα τα αλλα modules)
  const app = await NestFactory.create(AppModule);
  // ολες οι ρυθμισεις (cors, helmet, validation κτλ) ειναι στο bootstrap.ts για να τις ξαναχρησιμοποιουν και τα tests
  configureApp(app);
  // αν δεν εχει PORT στο .env παιρνουμε το 3000 by default
  const port = Number(process.env.PORT) || 3000;
  await app.listen(port);
  console.log(`API:     http://localhost:${port}/api/v1`);
  if (swaggerEnabled()) console.log(`Swagger: http://localhost:${port}/api/docs`);
}
// αν κατι παει στραβα στην εκινηση γραφουμε το λαθος και κλεινουμε την εφαρμογη με κωδικο 1
bootstrap().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
