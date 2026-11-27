// Όρια μεγέθους για κάθε κείμενο που δέχεται το API (προστασία από τεράστια payloads / DoS).
// Το συνολικό όριο σώματος αιτήματος είναι στο bootstrap.ts (BODY_LIMIT).
export const MAX = {
  /** ονόματα, τίτλοι, αριθμοί, ετικέτες */
  short: 300,
  /** URLs */
  url: 2_048,
  /** περιγραφές, αιτιολογίες, triggers, σημειώσεις */
  text: 5_000,
  /** κώδικας rules, markdown άρθρων, επικολλημένα πεδία, HTTP request/response */
  long: 200_000,
} as const;
