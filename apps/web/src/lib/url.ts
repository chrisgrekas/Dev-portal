// Ασφαλή URLs από δεδομένα χρηστών (gitUrl, links σε markdown):
// μόνο http(s) — ποτέ javascript:, data:, vbscript: κ.λπ.

/** Το URL αν είναι απόλυτο http(s), αλλιώς null. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Επιτρεπτά href/src μέσα σε markdown: http(s), mailto, άγκυρες (#) και σχετικά paths του portal. */
export const SAFE_URI = /^(?:https?:|mailto:|#|\/(?!\/))/i;
