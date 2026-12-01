// Κοινές ρυθμίσεις ασφαλείας: έλεγχος config στην εκκίνηση, session cookie, επιτρεπόμενα origins.
import type { CookieOptions } from 'express';

// true μονο οταν τρεχει με NODE_ENV=production
export const isProd = () => process.env.NODE_ENV === 'production';

/** Όνομα του HttpOnly cookie με το JWT της συνεδρίας. */
export const SESSION_COOKIE = 'dp_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // ίδιο με το expiresIn του JWT

export const sessionCookieOptions = (): CookieOptions => ({
  httpOnly: true, // δεν το διαβάζει JavaScript → ένα XSS δεν μπορεί να κλέψει το token
  sameSite: 'lax', // δεν στέλνεται σε cross-site POST/PATCH/DELETE (CSRF)
  secure: isProd(), // μόνο μέσω HTTPS σε production
  path: '/api',
});

/** Διαβάζει ένα cookie από το header χωρίς επιπλέον εξάρτηση. */
// δεν βαλαμε το cookie-parser πακετο, το διαβαζουμε μονοι μας απο το header
// το header ειναι κατι σαν: 'a=1; dp_session=xyz; b=2'
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      // αν το cookie εχει χαλασμενο encoding το decodeURIComponent πεταει error, οποτε γυρναμε null
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Origins που επιτρέπονται για CORS και για αιτήματα εγγραφής με cookie. */
export function allowedOrigins(): string[] {
  const list = (process.env.CORS_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  // σε dev αν δεν εχεις βαλει CORS_ORIGIN επιτρεπουμε το vite (localhost:5173)
  // σε production αδεια λιστα, και μετα το assertSecureConfig δεν αφηνει να ξεκινησει
  return list.length ? list : isProd() ? [] : ['http://localhost:5173'];
}

/** Όρια rate limiting (ανά IP, ανά λεπτό). Ρυθμίζονται από .env — τα tests τα ανεβάζουν. */
export const throttleLimit = () => Number(process.env.THROTTLE_LIMIT) || 100;
export const loginThrottleLimit = () => Number(process.env.LOGIN_THROTTLE_LIMIT) || 5;

/**
 * Fail-fast: σε production το API δεν ξεκινά με επικίνδυνες ρυθμίσεις.
 * Καλείται πριν δημιουργηθεί το app (main.ts) και ξανά στο configureApp.
 */
export function assertSecureConfig() {
  if (!isProd()) return;
  // μαζευουμε ολα τα προβληματα και τα πεταμε μαζι, για να μην τα διορθωνεις ενα ενα
  const problems: string[] = [];
  const secret = process.env.JWT_SECRET ?? '';
  if (!secret) problems.push('JWT_SECRET is missing');
  else if (secret.startsWith('change-me')) problems.push('JWT_SECRET still has the example value (change-me…)');
  else if (secret.length < 32) problems.push('JWT_SECRET must be at least 32 characters');
  const origins = allowedOrigins();
  if (!origins.length) problems.push('CORS_ORIGIN must list the portal origin(s), e.g. https://portal.example.com');
  if (origins.includes('*')) problems.push('CORS_ORIGIN must not be "*"');
  if (problems.length) {
    throw new Error(`Refusing to start in production:\n - ${problems.join('\n - ')}`);
  }
}
