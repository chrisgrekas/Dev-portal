// Workflow <-> markdown. Μόνο κείμενο, χωρίς βάση: το διαβάζει/γράφει το WorkflowImportService.
//
//   # Workflow: Ασφαλιστική – Βασικό
//   Trigger: Νέος φάκελος
//
//   | Κατάσταση | Επόμενη κατάσταση | Ρόλοι |
//   |---|---|---|
//   | Νέος | Σε εκτίμηση | Πραγματογνώμονας, Συνεργείο |
//   | Σε εκτίμηση | | |                      <- κενή επόμενη = τελική κατάσταση
import { MAX } from '../common/limits';

export const MAX_ROLES = 20;
export const MAX_ROLE_LENGTH = 100;
export const MAX_STEPS = 500;

export interface MarkdownError { line: number | null; message: string }
export interface ParsedTransition { from: string; to: string; roles: string[] }
export interface ParsedWorkflow {
  name: string | null;
  trigger: string | null;
  steps: string[]; // με τη σειρά που θα μπουν στο workflow
  transitions: ParsedTransition[];
  errors: MarkdownError[];
}

/** Κενά και αλλαγές γραμμής → ένα κενό. */
export const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Κλειδί σύγκρισης ονομάτων: χωρίς πεζά/κεφαλαία, τόνους και περιττά κενά («ΝΕΟΣ» = «Νέος »). */
export const nameKey = (s: string) =>
  squash(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');

/** Καθαρισμός ρόλων: χωρίς κενά και διπλά, με τη σειρά που γράφτηκαν. */
export function cleanRoles(roles: string[]): string[] {
  const seen = new Map<string, string>();
  for (const r of roles.map(squash)) if (r && !seen.has(nameKey(r))) seen.set(nameKey(r), r);
  return [...seen.values()];
}
export const sameRoles = (a: string[], b: string[]) => {
  const key = (r: string[]) => JSON.stringify(cleanRoles(r).map(nameKey).sort());
  return key(a) === key(b);
};

const escapeMd = (s: string) => squash(s).replace(/[\\|]/g, '\\$&');
const unescapeMd = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/** Κελιά μιας γραμμής πίνακα. Το «\|» είναι χαρακτήρας του κειμένου, όχι όριο κελιού. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 1; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) cur += line[i] + line[++i];
    else if (line[i] === '|') {
      out.push(cur);
      cur = '';
    } else cur += line[i];
  }
  if (cur.trim()) out.push(cur); // χωρίς «|» στο τέλος
  return out.map((c) => squash(unescapeMd(c)));
}

type Column = 'from' | 'to' | 'roles';
const COLUMN_LABEL: Record<Column, string> = { from: 'Κατάσταση', to: 'Επόμενη κατάσταση', roles: 'Ρόλοι' };
const HEADERS = new Map<string, Column>(
  ([
    ['Κατάσταση', 'from'], ['Όνομα κατάστασης', 'from'], ['Status', 'from'],
    ['Επόμενη κατάσταση', 'to'], ['Επόμενες καταστάσεις', 'to'], ['Next status', 'to'],
    ['Ρόλοι', 'roles'], ['Ρόλος', 'roles'], ['Roles', 'roles'],
  ] as [string, Column][]).map(([h, c]) => [nameKey(h), c]),
);
const isSeparator = (line: string) => cells(line).length > 0 && cells(line).every((c) => /^:?-+:?$/.test(c));
const blankDash = (s: string) => (/^[-–—]$/.test(s) ? '' : s);

export function parseWorkflowMarkdown(markdown: string): ParsedWorkflow {
  const errors: MarkdownError[] = [];
  const fail = (line: number | null, message: string) => errors.push({ line, message });
  const names: string[] = [];
  const triggers: string[] = [];
  const table: { line: number; text: string }[] = [];

  markdown.replace(/^﻿/, '').split(/\r\n|\r|\n/).forEach((raw, i) => {
    const text = raw.trim();
    const line = i + 1;
    if (text.startsWith('|')) {
      if (table.length && table[table.length - 1].line !== line - 1) fail(line, 'Ο πίνακας πρέπει να είναι ένας και χωρίς κενές γραμμές ανάμεσα.');
      table.push({ line, text });
      return;
    }
    const title = /^#\s+(?:workflow\s*:\s*)?(.+)$/i.exec(text);
    if (title) {
      if (names.length) fail(line, 'Υπάρχει δεύτερος τίτλος (#). Κάθε αρχείο έχει ένα workflow.');
      names.push(squash(unescapeMd(title[1])));
      return;
    }
    const trig = /^(?:trigger|πότε ενεργοποιείται)\s*:\s*(.*)$/i.exec(text);
    if (trig) {
      if (triggers.length) fail(line, 'Το Trigger υπάρχει δύο φορές.');
      triggers.push(squash(unescapeMd(trig[1])));
    }
  });
  const name = names[0] || null;
  const trigger = triggers[0] || null;
  if (name && name.length > MAX.short) fail(null, `Το όνομα του workflow ξεπερνά τους ${MAX.short} χαρακτήρες.`);
  if (trigger && trigger.length > MAX.text) fail(null, `Το Trigger ξεπερνά τους ${MAX.text} χαρακτήρες.`);

  const result: ParsedWorkflow = { name, trigger, steps: [], transitions: [], errors };
  if (!table.length) {
    fail(null, 'Δεν βρέθηκε πίνακας με στήλες «Κατάσταση | Επόμενη κατάσταση | Ρόλοι».');
    return result;
  }

  // ---------- επικεφαλίδα ----------
  let headerOk = true;
  const failHeader = (message: string) => {
    headerOk = false;
    fail(table[0].line, message);
  };
  const columns = cells(table[0].text).map((h) => {
    const clean = h.replace(/^\*\*(.*)\*\*$/, '$1');
    const col = HEADERS.get(nameKey(clean));
    if (!col) failHeader(`Άγνωστη στήλη «${clean}».`);
    return col;
  });
  for (const c of Object.keys(COLUMN_LABEL) as Column[]) {
    const n = columns.filter((x) => x === c).length;
    if (n === 0) failHeader(`Λείπει η στήλη «${COLUMN_LABEL[c]}».`);
    if (n > 1) failHeader(`Η στήλη «${COLUMN_LABEL[c]}» υπάρχει δύο φορές.`);
  }
  if (!table[1] || !isSeparator(table[1].text)) failHeader('Κάτω από την επικεφαλίδα λείπει η γραμμή |---|---|---|.');
  if (!headerOk) return result; // χωρίς σωστή επικεφαλίδα οι γραμμές δεν σημαίνουν κάτι

  // ---------- γραμμές ----------
  const sources = new Map<string, string>(); // κλειδί -> όνομα όπως γράφτηκε πρώτη φορά
  const targets = new Map<string, string>();
  const finals = new Map<string, { line: number; name: string }>(); // δηλώθηκαν τελικές (κενή επόμενη)
  const seen = new Map<string, number>();
  for (const { line, text } of table.slice(2)) {
    const row = cells(text);
    if (row.every((c) => !c)) continue;
    if (row.length > columns.length) {
      fail(line, 'Περισσότερα κελιά από τις στήλες. Αν ένα όνομα έχει «|», γράψε «\\|».');
      continue;
    }
    const get = (c: Column) => blankDash(row[columns.indexOf(c)] ?? '');
    const from = get('from');
    const to = get('to');
    const roles = cleanRoles(get('roles').split(','));
    if (!from) {
      fail(line, 'Λείπει η κατάσταση.');
      continue;
    }
    if (from.length > MAX.short || to.length > MAX.short) {
      fail(line, `Το όνομα κατάστασης ξεπερνά τους ${MAX.short} χαρακτήρες.`);
      continue;
    }
    if (roles.length > MAX_ROLES) fail(line, `Περισσότεροι από ${MAX_ROLES} ρόλοι.`);
    if (roles.some((r) => r.length > MAX_ROLE_LENGTH)) fail(line, `Ένας ρόλος ξεπερνά τους ${MAX_ROLE_LENGTH} χαρακτήρες.`);

    const fk = nameKey(from);
    if (!sources.has(fk)) sources.set(fk, from);
    if (!to) {
      if (roles.length) fail(line, 'Υπάρχουν ρόλοι χωρίς επόμενη κατάσταση.');
      if (!finals.has(fk)) finals.set(fk, { line, name: from });
      continue;
    }
    const tk = nameKey(to);
    if (!targets.has(tk)) targets.set(tk, to);
    const pair = JSON.stringify([fk, tk]);
    if (seen.has(pair)) {
      fail(line, `Η μετάβαση «${from} → ${to}» υπάρχει ήδη στη γραμμή ${seen.get(pair)}.`);
      continue;
    }
    seen.set(pair, line);
    result.transitions.push({ from, to, roles });
  }
  const withNext = new Set(result.transitions.map((t) => nameKey(t.from)));
  for (const [key, f] of finals) {
    if (withNext.has(key)) fail(f.line, `Η «${f.name}» έχει εδώ κενή επόμενη κατάσταση, αλλά σε άλλη γραμμή έχει μεταβάσεις.`);
  }
  // σειρά: όπως εμφανίζονται στη στήλη «Κατάσταση», μετά όσες υπάρχουν μόνο ως επόμενες
  result.steps = [...sources.values(), ...[...targets].filter(([k]) => !sources.has(k)).map(([, v]) => v)];
  if (!result.steps.length && !errors.length) fail(null, 'Ο πίνακας δεν έχει καταστάσεις.');
  if (result.steps.length > MAX_STEPS) fail(null, `Περισσότερες από ${MAX_STEPS} καταστάσεις.`);
  return result;
}

export function toWorkflowMarkdown(wf: {
  name: string;
  trigger: string | null;
  steps: { id: number; name: string }[];
  transitions: { fromStepId: number; toStepId: number; roles: string[] }[];
}): string {
  const names = new Map(wf.steps.map((s) => [s.id, s.name]));
  const row = (...c: string[]) => `| ${c.map(escapeMd).join(' | ')} |`;
  const rows = wf.steps.flatMap((s) => {
    const out = wf.transitions.filter((t) => t.fromStepId === s.id);
    return out.length ? out.map((t) => row(s.name, names.get(t.toStepId) ?? '', t.roles.join(', '))) : [row(s.name, '', '')];
  });
  return [
    `# Workflow: ${escapeMd(wf.name)}`,
    ...(wf.trigger?.trim() ? [`Trigger: ${escapeMd(wf.trigger)}`] : []),
    '',
    row(COLUMN_LABEL.from, COLUMN_LABEL.to, COLUMN_LABEL.roles),
    '|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}
