import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

export type Role = 'admin' | 'editor' | 'viewer' | 'sales';
// αυτος ειναι ο τρεχων χρηστης (η το api key) που κανει το request
// τον βαζει το AuthGuard στο req.principal
export interface Principal {
  kind: 'user' | 'apikey';
  id: number;
  name: string; // email ή όνομα API key — χρησιμοποιείται ως author
  role: Role;
}

export const IS_PUBLIC = 'isPublic';
// βαλε @Public() πανω απο ενα endpoint για να μην θελει login (π.χ. το ιδιο το login)
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ROLES = 'roles';
/** Ποιοι ρόλοι επιτρέπονται. Χωρίς @Roles: αρκεί να είσαι συνδεδεμένος (και viewer). */
// π.χ. @Roles('admin') = μονο admin. για εγγραφες χωρις @Roles βλεπε το WRITE_ROLES στο auth.guard
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

/** Ο συνδεδεμένος χρήστης/σύστημα. Για author στο ιστορικό. */
// χρηση: create(@CurrentUser() p: Principal) και ετσι εχεις τον χρηστη μεσα στο endpoint
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest().principal,
);

// τι γραφουμε σαν author στο ιστορικο. για τα keys βαζουμε μπροστα apikey: για να ξεχωριζουν απο τους ανθρωπους
export const authorOf = (p: Principal) => (p.kind === 'apikey' ? `apikey:${p.name}` : p.name);
