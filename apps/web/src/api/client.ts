// Η συνεδρία ζει σε HttpOnly cookie που βάζει ο server στο login: το JavaScript δεν βλέπει ποτέ το token
// (άρα ένα XSS δεν μπορεί να το κλέψει). Ο browser το στέλνει μόνος του σε κάθε αίτημα.
const BASE = import.meta.env.VITE_API_URL ?? '/api/v1';

// Παλιές εκδόσεις κρατούσαν το JWT στο localStorage — το σβήνουμε αν έχει μείνει.
try {
  localStorage.removeItem('devportal.token');
} catch {
  /* storage μπλοκαρισμένο */
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

type QueryValue = string | number | undefined | null;

export async function api<T>(
  path: string,
  opts: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; query?: Record<string, QueryValue> } = {},
): Promise<T> {
  const url = new URL(BASE + path, window.location.origin);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  // FormData (ανέβασμα αρχείου): το Content-Type με το boundary το βάζει μόνος του ο browser
  const isForm = opts.body instanceof FormData;
  if (opts.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: isForm ? (opts.body as FormData) : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'include', // στέλνει το session cookie και όταν το API είναι σε άλλο origin (VITE_API_URL)
    });
  } catch {
    throw new ApiError(0, 'Δεν υπάρχει σύνδεση με τον server.');
  }

  // Η συνεδρία έληξε ενώ ο χρήστης δούλευε → πίσω στο login (όχι για τα ίδια τα login / me).
  if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized();

  if (!res.ok) {
    let message = res.statusText;
    try {
      const j = await res.json();
      message = Array.isArray(j.message) ? j.message.join(' · ') : (j.message ?? message);
    } catch {
      /* όχι JSON */
    }
    throw new ApiError(res.status, message);
  }

  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const KNOWN: Record<string, string> = {
  'Invalid credentials': 'Λάθος email ή κωδικός.',
  'ThrottlerException: Too Many Requests': 'Πολλές προσπάθειες. Περίμενε ένα λεπτό και δοκίμασε ξανά.',
  'Cross-site request blocked': 'Το αίτημα μπλοκαρίστηκε για λόγους ασφαλείας.',
  'Code is identical to the current version': 'Ο κώδικας είναι ίδιος με την τρέχουσα έκδοση.',
  'User exists': 'Υπάρχει ήδη χρήστης με αυτό το email.',
  'Sales can only create to-do requests without a workflow': 'Ως Sales μπορείς να καταχωρείς αιτήματα μόνο σε To-do και χωρίς workflow.',
  'Sales can only edit their own requests': 'Ως Sales μπορείς να επεξεργαστείς μόνο τα δικά σου αιτήματα.',
  'Sales cannot change the request status': 'Ως Sales δεν μπορείς να αλλάξεις την κατάσταση του αιτήματος.',
  'Cannot demote the last admin': 'Δεν γίνεται: είναι ο τελευταίος admin. Κάνε πρώτα κάποιον άλλον admin.',
  'Customer number already exists': 'Υπάρχει ήδη πελάτης με αυτόν τον αριθμό.',
  'Workflow changed since the preview': 'Το workflow άλλαξε μετά την προεπισκόπηση. Κάνε νέα προεπισκόπηση.',
  'Rules changed since the preview': 'Κάτι άλλαξε μετά την προεπισκόπηση. Κάνε νέα προεπισκόπηση.',
  'myClaim ID already exists': 'Υπάρχει ήδη ruleset με αυτό το myClaim ID.',
  'Nothing to change': 'Το αρχείο δεν αλλάζει κάτι.',
  'Environment already exists': 'Το περιβάλλον υπάρχει ήδη.',
  'Both steps must belong to this workflow': 'Και τα δύο βήματα πρέπει να ανήκουν σε αυτό το workflow.',
  'customerNumber must be exactly 7 digits': 'Ο αριθμός πελάτη πρέπει να έχει ακριβώς 7 ψηφία.',
  'File too large': 'Το αρχείο ξεπερνά τα 5MB.',};

/** Μήνυμα σφάλματος για τον χρήστη, στα ελληνικά όπου γίνεται. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (KNOWN[e.message]) return KNOWN[e.message];
    if (e.status === 0) return e.message;
    if (e.status === 401) return 'Η συνεδρία έληξε. Συνδέσου ξανά.';
    if (e.status === 403) return 'Δεν έχεις δικαίωμα για αυτή την ενέργεια.';
    if (e.status === 404) return 'Δεν βρέθηκε.';
    if (e.status === 413) return 'Το περιεχόμενο είναι πολύ μεγάλο.';
    if (e.status === 429) return 'Πολλές προσπάθειες. Περίμενε ένα λεπτό και δοκίμασε ξανά.';
    if (e.status >= 500) return 'Σφάλμα του server. Δοκίμασε ξανά σε λίγο.';
    return e.message;
  }
  return 'Κάτι πήγε στραβά.';
}
