// Κοινά για την προβολή ιστορικού αλλαγών.
import { REQUEST_STATUSES, type RequestStatus } from '../api/types';
import { msg, tr, type Text } from './i18n';

/** «status todo done» (αλλαγή κατάστασης αιτήματος) -> { from, to } */
export function parseStatusAction(action: string): { from: RequestStatus; to: RequestStatus } | null {
  const m = /^status (\w+) (\w+)$/.exec(action);
  const known = (s: string): s is RequestStatus => REQUEST_STATUSES.some((x) => x.value === s);
  return m && known(m[1]) && known(m[2]) ? { from: m[1], to: m[2] } : null;
}

const ENTITY_LABEL: Record<string, string> = {
  Customer: 'Πελάτης',
  Workflow: 'Workflow',
  Rule: 'Rule',
  Ruleset: 'Ruleset',
  WikiArticle: 'Άρθρο wiki',
  WikiField: 'Πεδίο wiki',
  CustomerRequest: 'Αίτημα πελάτη',
  Product: 'Προϊόν',
};
export const entityLabel = (type: string) => tr(ENTITY_LABEL[type] ?? type);

export const ENTITY_ROUTE: Record<string, string> = {
  Rule: 'rules',
  Ruleset: 'rulesets',
  Workflow: 'workflows',
  WikiArticle: 'wiki',
};

const SIMPLE: Record<string, Text> = {
  create: 'Δημιουργία',
  update: 'Αλλαγή στοιχείων',
  archive: 'Διαγραφή (αρχειοθέτηση)',
  restore: 'Επαναφορά',
  'import markdown': 'Ενημέρωση από md',
  'import myclaim': 'Ενημέρωση από myClaim',
  'description update': 'Αλλαγή περιγραφής',
  'description clear': 'Διαγραφή περιγραφής',
};
const STEP = { add: 'Νέο βήμα «{x}»', update: 'Αλλαγή βήματος «{x}»', delete: 'Διαγραφή βήματος «{x}»' } as const;

export function describeAction(action: string) {
  if (Object.hasOwn(SIMPLE, action)) return msg(SIMPLE[action]);
  if (parseStatusAction(action)) return msg('Αλλαγή status');
  if (action.startsWith('delete') && !action.startsWith('delete step ')) return `${msg('Διαγραφή')}${action.slice(6)}`;
  const v = /^version (\d+)$/.exec(action);
  if (v) return msg('Νέα έκδοση v{n}', { n: v[1] });
  const step = /^(add|update|delete) step "(.*)"$/.exec(action);
  if (step) return msg(STEP[step[1] as keyof typeof STEP], { x: step[2] });
  if (action.startsWith('add transition')) return msg('Νέα μετάβαση');
  const transition = /^update transition "(.*)"$/.exec(action);
  if (transition) return msg('Αλλαγή ρόλων «{x}»', { x: transition[1] });
  const product = /^product (add|remove) "(.*)"$/.exec(action);
  if (product) return msg(product[1] === 'add' ? 'Προσθήκη προϊόντος «{x}»' : 'Αφαίρεση προϊόντος «{x}»', { x: product[2] });
  return action;
}
