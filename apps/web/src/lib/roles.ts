// Εμφάνιση workflow: χρώμα ανά ρόλο του myClaim και χρώμα τελικών καταστάσεων από το όνομά τους.

/** Πεζά, χωρίς τόνους και περιττά κενά («Ασφαλιστική » → «ασφαλιστικη»). */
const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

type RoleKey = 'insurance' | 'expert' | 'repairer' | 'fleet' | 'manufacturer' | 'default';

// Αγγλικά και ελληνικά ονόματα (γραμμένα όπως τα βγάζει το normalize). Νέος ρόλος → πρόσθεσέ τον εδώ.
const ROLE_KEYS = new Map<string, RoleKey>([
  ['insurance', 'insurance'], ['ασφαλιστικη', 'insurance'], ['ασφαλιστικη εταιρεια', 'insurance'], ['ασφαλιστικη εταιρια', 'insurance'],
  ['expert', 'expert'], ['πραγματογνωμονας', 'expert'],
  ['repairer', 'repairer'], ['συνεργειο', 'repairer'], ['επισκευαστης', 'repairer'],
  ['fleet', 'fleet'], ['στολος', 'fleet'],
  ['manufacturer', 'manufacturer'], ['κατασκευαστης', 'manufacturer'],
]);

/** Χρώματα του pill. Οι τιμές είναι CSS variables (styles.css), ώστε να αλλάζουν με το σκούρο θέμα. */
export function getRoleTheme(role: string): { bg: string; text: string } {
  const key = ROLE_KEYS.get(normalize(role)) ?? 'default';
  return { bg: `var(--role-${key}-bg)`, text: `var(--role-${key}-text)` };
}

/** Χρώμα τελικής κατάστασης από το όνομα· null = δεν το ξέρουμε, μένει η προεπιλογή. */
export function finalStateColor(name: string): 'green' | 'red' | null {
  const n = normalize(name);
  if (/ακυρ|απορρι|cancel|reject|declin/.test(n)) return 'red';
  if (/^(μη|δεν|not) /.test(n)) return null; // «Μη ολοκληρωμένος»
  return /^ολοκληρω|\sολοκληρω|\bcomplete|\bfinished\b|\bdone\b/.test(n) ? 'green' : null;
}
