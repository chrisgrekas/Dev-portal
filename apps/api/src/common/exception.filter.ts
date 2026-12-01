import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';

/**
 * Global filter: τα αναμενόμενα σφάλματα (HttpException: 400/401/403/404/409/429) περνούν όπως είναι.
 * Οτιδήποτε άλλο (σφάλμα βάσης, bug) γράφεται στο log του server και ο client παίρνει μόνο
 * ένα γενικό 500 — ποτέ μήνυμα SQL, stack trace ή εσωτερικά ονόματα.
 */
// το @Catch() χωρις ορισμα πιανει ΟΛΑ τα exceptions, οχι μονο τα HttpException
@Catch()
export class SafeExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Unhandled');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<{ method: string; url: string }>();

    // τα δικα μας λαθη (NotFoundException κτλ) τα στελνουμε οπως ειναι γιατι τα μηνυματα τους τα γραψαμε εμεις
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status < 500) {
        res.status(status).json(exception.getResponse());
        return;
      }
    }
    // Σφάλματα του body-parser (π.χ. 413 πολύ μεγάλο σώμα, 400 άκυρο JSON): δηλώνουν οι ίδια ότι
    // το μήνυμά τους είναι ασφαλές για τον client (expose: true).
    const e = exception as { status?: unknown; expose?: unknown; message?: unknown };
    if (typeof e?.status === 'number' && e.status >= 400 && e.status < 500 && e.expose === true) {
      res.status(e.status).json({ statusCode: e.status, message: String(e.message ?? 'Bad request') });
      return;
    }

    // Στο log: μέθοδος + path (χωρίς query/body, που μπορεί να έχουν δεδομένα) και το σφάλμα.
    // κοβουμε το query string γιατι μπορει να εχει μεσα ευαισθητα δεδομενα
    const path = req.url.split('?')[0];
    this.log.error(`${req.method} ${path}`, exception instanceof Error ? exception.stack : String(exception));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: 'Internal server error' });
  }
}
