// Log αιτημάτων: μία γραμμή ανά αίτημα σε ημερήσιο αρχείο (access-YYYY-MM-DD.log).
// Γράφει ΜΟΝΟ ώρα, μέθοδο, path, status, διάρκεια και χρήστη — ποτέ query, body, headers, cookies ή κωδικούς.
import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { createWriteStream, mkdirSync, readdirSync, rmSync, type WriteStream } from 'fs';
import { join, resolve } from 'path';
import { authorOf, type Principal } from '../auth/auth.decorators';

const FILE_RE = /^access-(\d{4}-\d{2}-\d{2})\.log$/;
const DEFAULT_DAYS = 14;

/** Φάκελος των logs: LOG_DIR ή apps/api/logs (ίδιος από src/ και dist/). */
export const logDir = () => resolve(process.env.LOG_DIR || join(__dirname, '../../logs'));

/** Πόσες ημέρες κρατάμε. Άκυρη τιμή = προεπιλογή, ώστε ένα λάθος στο .env να μη σβήσει τα πάντα. */
export const logDays = () => {
  const n = Number(process.env.LOG_DAYS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAYS;
};

/** Τοπική ώρα του server: «2026-01-31 14:05:09» (το sv-SE δίνει αυτή τη μορφή). */
const stamp = (d: Date) => d.toLocaleString('sv-SE');

/** Σβήνει τα αρχεία log που είναι παλιότερα από `days` ημέρες. Δεν αγγίζει τίποτε άλλο στον φάκελο. */
export function removeOldLogs(dir: string, days: number, now = new Date()) {
  const oldest = stamp(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1)).slice(0, 10);
  for (const name of readdirSync(dir)) {
    const day = FILE_RE.exec(name)?.[1];
    if (day && day < oldest) rmSync(join(dir, name), { force: true });
  }
}

/** Express middleware. Πρόβλημα με το αρχείο (δίσκος, δικαιώματα) δεν επηρεάζει ποτέ τα αιτήματα. */
export function accessLog() {
  const log = new Logger('AccessLog');
  let day = '';
  let stream: WriteStream | null = null;

  // Νέο αρχείο κάθε μέρα. Αν δεν ανοίγει, μία προειδοποίηση και ξαναδοκιμάζουμε την επόμενη μέρα.
  const open = (today: string) => {
    stream?.end();
    stream = null;
    day = today;
    const failed = (e: unknown) => {
      log.warn(`Δεν γράφεται log αιτημάτων: ${e instanceof Error ? e.message : String(e)}`);
    };
    try {
      const dir = logDir();
      mkdirSync(dir, { recursive: true });
      const s = createWriteStream(join(dir, `access-${today}.log`), { flags: 'a' });
      s.on('error', (e) => {
        if (stream === s) stream = null;
        failed(e);
      });
      stream = s;
      removeOldLogs(dir, logDays());
    } catch (e) {
      failed(e);
    }
  };

  return (req: Request & { principal?: Principal }, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();
    const path = req.originalUrl.split('?')[0];
    // το 'close' έρχεται πάντα, και όταν ο client έκλεισε τη σύνδεση πριν την απάντηση
    res.once('close', () => {
      const time = stamp(new Date());
      if (time.slice(0, 10) !== day) open(time.slice(0, 10));
      const ms = Number((process.hrtime.bigint() - start) / 1_000_000n);
      const status = res.writableFinished ? res.statusCode : 'aborted';
      // το όνομα ενός API key είναι ελεύθερο κείμενο: χωρίς αλλαγές γραμμής, ώστε να μη «φτιάχνει» ψεύτικες γραμμές
      const user = req.principal ? authorOf(req.principal).replace(/[\s\p{C}]+/gu, ' ') : '-';
      stream?.write(`${time} ${req.method} ${path} ${status} ${ms}ms ${user}\n`);
    });
    next();
  };
}
