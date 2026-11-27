import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { SafeExceptionFilter } from './common/exception.filter';
import { allowedOrigins, assertSecureConfig, isProd, SESSION_COOKIE } from './common/security';

/** Μέγιστο μέγεθος σώματος αιτήματος (JSON). Τα μεγαλύτερα παίρνουν 413. */
export const BODY_LIMIT = '1mb';

/** Swagger (/api/docs): πάντα σε dev· σε production μόνο με ρητό ENABLE_SWAGGER=true. */
export const swaggerEnabled = () => !isProd() || process.env.ENABLE_SWAGGER === 'true';

/** Κοινή ρύθμιση για main.ts και tests. */
export function configureApp(nest: INestApplication) {
  assertSecureConfig();
  const app = nest as NestExpressApplication;

  // Πίσω από reverse proxy (nginx κ.λπ.): για σωστή IP στο rate limiting. π.χ. TRUST_PROXY=1
  if (process.env.TRUST_PROXY) {
    const v = process.env.TRUST_PROXY;
    app.set('trust proxy', /^\d+$/.test(v) ? Number(v) : v === 'true' ? true : v);
  }
  app.disable('x-powered-by');

  // Security headers. Το API σερβίρει μόνο JSON (+ Swagger σε dev), οπότε αυστηρό CSP.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"], // Swagger UI
          imgSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          frameAncestors: ["'none'"],
          formAction: ["'self'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
      hsts: isProd() ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );

  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: false });

  app.setGlobalPrefix('api/v1');
  // Μόνο τα ρητά origins (ποτέ «*»)· credentials για το session cookie.
  app.enableCors({ origin: allowedOrigins(), credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new SafeExceptionFilter());
  app.enableShutdownHooks();

  if (swaggerEnabled()) {
    const config = new DocumentBuilder()
      .setTitle('DAT Hellas Dev Portal API')
      .setDescription(
        'Workflows, rules, rulesets, snippets και ιστορικό αλλαγών για weDAT/myClaim. ' +
          'Συνδέσου με POST /auth/login (το session cookie μπαίνει αυτόματα) ή χρησιμοποίησε X-API-Key.',
      )
      .setVersion('0.1')
      .addCookieAuth(SESSION_COOKIE)
      .addApiKey({ type: 'apiKey', name: 'X-API-Key', in: 'header' }, 'api-key')
      .build();
    SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config));
  }
}
