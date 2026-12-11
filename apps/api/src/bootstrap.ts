import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { accessLog } from './common/access-log';
import { SafeExceptionFilter } from './common/exception.filter';
import { allowedOrigins, assertSecureConfig, isProd, SESSION_COOKIE } from './common/security';

/** Μέγιστο μέγεθος σώματος αιτήματος (JSON). Τα μεγαλύτερα παίρνουν 413. */
export const BODY_LIMIT = '1mb';

/** Swagger (/api/docs): πάντα σε dev· σε production μόνο με ρητό ENABLE_SWAGGER=true. */
export const swaggerEnabled = () => !isProd() || process.env.ENABLE_SWAGGER === 'true';

/** Κοινή ρύθμιση για main.ts και tests. */
// ΠΡΟΣΟΧΗ: αυτη η συναρτηση καλειτε και απο το main.ts και απο τα tests (api.spec.ts)
// οποτε αν αλαξεις κατι εδω αλαζει και στα δυο
export function configureApp(nest: INestApplication) {
  assertSecureConfig();
  // κανουμε cast σε express app γιατι θελουμε τα set/disable/useBodyParser που εχει μονο το express
  const app = nest as NestExpressApplication;

  // Πίσω από reverse proxy (nginx κ.λπ.): για σωστή IP στο rate limiting. π.χ. TRUST_PROXY=1
  if (process.env.TRUST_PROXY) {
    const v = process.env.TRUST_PROXY;
    app.set('trust proxy', /^\d+$/.test(v) ? Number(v) : v === 'true' ? true : v);
  }
  // κρυβουμε το header X-Powered-By: Express για να μην ξερει καποιος τι τρεχουμε απο πισω
  app.disable('x-powered-by');

  // Πρώτο από όλα, ώστε να γράφονται και όσα απορρίπτονται νωρίς (413, 401, 429).
  app.use(accessLog());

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

  // οριο στο μεγεθος του body, αλλιως καποιος θα μπορουσε να στειλει 1GB json και να πεσει ο server
  app.useBodyParser('json', { limit: BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: false });

  // ολα τα endpoints ξεκινανε με /api/v1 (π.χ. /api/v1/rules)
  app.setGlobalPrefix('api/v1');
  // Μόνο τα ρητά origins (ποτέ «*»)· credentials για το session cookie.
  app.enableCors({ origin: allowedOrigins(), credentials: true });
  // whitelist: πεταει πεδια που δεν ειναι στο DTO
  // forbidNonWhitelisted: αντι να τα πεταει γυρναει 400 (ετσι δεν μπορεις να στειλεις π.χ. author μονος σου)
  // transform: μετατρεπει τα strings του query σε numbers κτλ
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  // ο δικος μας filter για τα errors ωστε να μην βγαινουν stack traces προς τα εξω
  app.useGlobalFilters(new SafeExceptionFilter());
  // για να κλεινει σωστα το pool της βασης οταν σταματαμε τον server (βλ. db.module.ts)
  app.enableShutdownHooks();

  // το swagger ειναι η σελιδα με τα docs του api, την βλεπεις στο /api/docs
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
