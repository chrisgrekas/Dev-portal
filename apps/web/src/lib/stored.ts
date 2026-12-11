// Κείμενα που γράφει στη βάση το ίδιο το portal στα ελληνικά (εισαγωγή από myClaim, αυτόματες αιτιολογίες).
// Η βάση δεν αλλάζει· μεταφράζονται μόνο όταν εμφανίζονται και μόνο όσα ταιριάζουν ολόκληρα. Ονόματα πεδίων,
// μηνύματα και ό,τι άλλο ανήκει στον πελάτη ή το έγραψε άνθρωπος μένουν όπως είναι.
import { parseCondition, parseParams, type ConditionLine } from './condition';
import { getLang, msg, type Text } from './i18n';

/** Μεταφράζει το κείμενο μόνο αν είναι ένα από τα επιτρεπτά. */
const only = (allowed: readonly Text[], s: string) => ((allowed as readonly string[]).includes(s) ? msg(s as Text) : s);

// ---------- συνθήκες ----------
export function trConditionLine(l: ConditionLine): ConditionLine {
  const join = l.join && only(['ΚΑΙ', 'Ή'], l.join);
  if (l.kind === 'term') {
    return { ...l, join, op: only(['σε', 'όχι σε', 'είναι κενό', 'δεν είναι κενό'], l.op), value: only(['ναι', 'όχι'], l.value) };
  }
  const group = /^Ομάδα «(.*)»: (.*?)(, όπου)?$/.exec(l.text);
  if (!group) return { ...l, join };
  return { ...l, join, text: msg(group[3] ? 'Ομάδα «{name}»: {source}, όπου' : 'Ομάδα «{name}»: {source}', { name: group[1], source: group[2] }) };
}

/** Ολόκληρη η συνθήκη ως κείμενο (αντιγραφή, διαφορές εκδόσεων). */
export function trCondition(condition: string): string {
  const lines = getLang() === 'el' ? null : parseCondition(condition);
  if (!lines) return condition;
  return lines
    .map(trConditionLine)
    .map((l) => '  '.repeat(l.depth) + [l.join, ...(l.kind === 'term' ? [l.field, l.op, l.value] : [l.text])].filter(Boolean).join('\t'))
    .join('\n');
}

// ---------- ενέργειες ----------
const PARAM_NAMES = ['Χαρακτηριστικά', 'Ρόλοι πελατών', 'Λειτουργία', 'Πρότυπο email', 'Προς', 'Τύπος', 'Εικονίδιο', 'Τίτλος', 'Μήνυμα'] as const;
const ROLES = ['Ασφαλιστική εταιρεία', 'Πραγματογνώμονας', 'Συνεργείο'] as const;

/** «Πραγματογνώμονας (εταιρεία)»· διευθύνσεις email και άγνωστοι ρόλοι μένουν. */
function trRole(s: string) {
  const m = /^(.+) \((εταιρεία|χρήστες)\)$/.exec(s);
  return m ? `${only(ROLES, m[1])} (${msg(m[2] as Text)})` : only(ROLES, s);
}

/** Παράμετρος ενέργειας: το όνομα, και η τιμή μόνο όπου τη γράψαμε εμείς (τύπος μηνύματος, ρόλοι, λειτουργία). */
export function trParam(p: { name: string; value: string }): { name: string; value: string } {
  if (getLang() === 'el') return p;
  const name = p.name === 'Εμφάνιση' ? msg('Εμφάνιση (μήνυμα)') : only(PARAM_NAMES, p.name);
  switch (p.name) {
    case 'Τύπος':
      return { name, value: only(['Σφάλμα', 'Προειδοποίηση', 'Πληροφορία'], p.value) };
    case 'Λειτουργία':
      return { name, value: only(['Προσθήκη'], p.value) };
    case 'Ρόλοι πελατών':
    case 'Προς':
    case 'CC':
    case 'BCC':
      return { name, value: p.value.split(', ').map(trRole).join(', ') };
    default:
      return { name, value: p.value };
  }
}

/** Περιεχόμενο ενέργειας τύπου «κείμενο»: παράμετροι ή οι σημειώσεις που βάζει η εισαγωγή. */
export function trContent(content: string): string {
  if (getLang() === 'el') return content;
  const params = parseParams(content);
  if (params) return params.map(trParam).map((p) => `${p.name}\t${p.value.replace(/\n/g, '\n\t')}`).join('\n');
  const workflow = /^(myClaim workflow \d+) \(δεν είναι στη λίστα workflows του πελάτη\)$/.exec(content);
  if (workflow) return msg('{x} (δεν είναι στη λίστα workflows του πελάτη)', { x: workflow[1] });
  const rule = /^(«.*» \(myClaim rule \d+\)) — δεν υπάρχει ακόμη στο portal$/.exec(content);
  if (rule) return msg('{x} — δεν υπάρχει ακόμη στο portal', { x: rule[1] });
  return content;
}

/** Η περιγραφή «Πρότυπο: …» που βάζει η εισαγωγή στις ενέργειες με πρότυπο. */
export function trActionDescription(s: string): string {
  const m = /^Πρότυπο: (.* \(\d+\)|myClaim #\d+)$/.exec(s);
  return m ? msg('Πρότυπο: {x}', { x: m[1] }) : s;
}

// ---------- ιστορικό / workflows ----------
/** Ρόλοι μετάβασης όπως τους γράφει η εισαγωγή· όσοι γράφτηκαν αλλιώς μένουν. */
export const trWorkflowRole = (s: string) => only(['Ασφαλιστική', 'Πραγματογνώμονας', 'Συνεργείο'], s);

const REASONS = ['Εισαγωγή από myClaim', 'Αρχική καταχώρηση', 'Από αίτημα πελάτη', 'Placeholder — δημιουργήθηκε από φόρμα'] as const;

/** Αιτιολογία αλλαγής: μόνο οι αυτόματες· όσες έγραψε άνθρωπος μένουν. */
export function trReason(s: string): string {
  const copy = /^Αντιγραφή από («.*» \(#\d+(?:, v\d+)?\))$/.exec(s);
  return copy ? msg('Αντιγραφή από {x}', { x: copy[1] }) : only(REASONS, s);
}
