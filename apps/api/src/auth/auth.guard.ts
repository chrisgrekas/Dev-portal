import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import { createHash } from 'crypto';
import { InjectDb } from '../db/db.module';
import type { DB } from '../db/client';
import { apiKeys, users } from '../db/schema';
import { allowedOrigins, readCookie, SESSION_COOKIE } from '../common/security';
import { IS_PUBLIC, Principal, Role, ROLES } from './auth.decorators';

// στην βαση δεν σωζουμε το key αλλα το sha256 του, οπως με τους κωδικους (αν κλεψουν την βαση δεν εχουν τα keys)
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

// αυτα δεν αλαζουν τιποτα, οποτε δεν χρειαζονται ελεγχο CSRF
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const WRITE_ROLES: Role[] = ['admin', 'editor'];

/**
 * Global guard: ΚΑΘΕ endpoint θέλει είτε
 *  - το HttpOnly session cookie (χρήστες, μέσω POST /auth/login)
 *  - X-API-Key: <key>            (συστήματα / scripts)
 * εκτός αν έχει @Public().
 *
 * Επιπλέον:
 *  - CSRF: εγγραφές με cookie από ξένο origin απορρίπτονται (πέρα από το SameSite=Lax).
 *  - Default-deny: εγγραφή (POST/PATCH/PUT/DELETE) χωρίς @Roles επιτρέπεται μόνο σε admin/editor,
 *    ώστε ένα νέο endpoint που ξέχασε το @Roles να μην ανοίγει εγγραφή σε viewers.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private jwt: JwtService, @InjectDb() private db: DB) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    // ο decorator μπορει να ειναι ειτε πανω στην μεθοδο ειτε πανω στην κλαση, κοιταμε και τα δυο
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const auth = await this.authenticate(req);
    if (!auth) throw new UnauthorizedException('Missing or invalid session / API key');
    // το βαζουμε στο request για να το παρει μετα το @CurrentUser()
    req.principal = auth.principal;

    const write = !SAFE_METHODS.has(String(req.method).toUpperCase());
    if (write && auth.viaCookie) this.assertSameSiteRequest(req);

    // αν δεν εχει @Roles και ειναι εγγραφη => μονο admin/editor. αν ειναι GET χωρις @Roles => ολοι
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, targets) ?? (write ? WRITE_ROLES : undefined);
    if (roles && !roles.includes(auth.principal.role)) throw new ForbiddenException(`Requires role: ${roles.join(' or ')}`);
    return true;
  }

  /** Ο browser στέλνει πάντα Origin σε POST/PATCH/DELETE· αν είναι ξένο, είναι CSRF. */
  private assertSameSiteRequest(req: any) {
    // το Sec-Fetch-Site το βαζουν μονοι τους οι καινουργιοι browsers και δεν μπορει να το αλαξει η σελιδα
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite === 'cross-site') throw new ForbiddenException('Cross-site request blocked');
    const origin = req.headers['origin'];
    if (typeof origin !== 'string' || !origin) return; // όχι browser (curl, scripts) → δεν υπάρχει CSRF
    // αν το origin ειναι ιδιο με το host (π.χ. nginx που τα σερβιρει ολα μαζι) ειναι οκ
    const host = req.headers['host'];
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === host;
    } catch {
      /* άκυρο Origin */
    }
    if (!sameHost && !allowedOrigins().includes(origin)) throw new ForbiddenException('Cross-site request blocked');
  }

  private async authenticate(req: any): Promise<{ principal: Principal; viaCookie: boolean } | null> {
    // 1. πρωτα κοιταμε για API key (scripts)
    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey === 'string' && apiKey) {
      const [row] = await this.db.select({ id: apiKeys.id, name: apiKeys.name, role: apiKeys.role })
        .from(apiKeys).where(eq(apiKeys.hashedKey, hashKey(apiKey)));
      if (!row) return null;
      // κραταμε ποτε χρησιμοποιηθηκε τελευταια φορα για να ξερει ο admin ποια keys ειναι νεκρα
      await this.db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.id));
      return { principal: { kind: 'apikey', id: row.id, name: row.name, role: row.role }, viaCookie: false };
    }
    // 2. αλιως κοιταμε για το cookie του browser
    const token = readCookie(req.headers['cookie'], SESSION_COOKIE);
    if (!token) return null;
    let sub: unknown;
    // το verifyAsync πεταει error αν το token εληξε η αν το αλαξε καποιος, τοτε απλα δεν εισαι συνδεδεμενος
    try {
      sub = (await this.jwt.verifyAsync(token)).sub;
    } catch {
      return null;
    }
    if (typeof sub !== 'number') return null;
    // Ο ρόλος διαβάζεται από τη βάση σε κάθε αίτημα (όχι από το token): αλλαγή ρόλου ή διαγραφή
    // χρήστη ισχύει αμέσως, όχι όταν λήξει το cookie.
    const [u] = await this.db.select({ id: users.id, email: users.email, role: users.role }).from(users).where(eq(users.id, sub));
    if (!u) return null;
    return { principal: { kind: 'user', id: u.id, name: u.email, role: u.role }, viaCookie: true };
  }
}
