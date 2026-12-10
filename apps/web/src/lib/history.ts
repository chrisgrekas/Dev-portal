// Κοινά για την προβολή ιστορικού αλλαγών.
import { REQUEST_STATUSES, type RequestStatus } from '../api/types';

/** «status todo done» (αλλαγή κατάστασης αιτήματος) -> { from, to } */
export function parseStatusAction(action: string): { from: RequestStatus; to: RequestStatus } | null {
  const m = /^status (\w+) (\w+)$/.exec(action);
  const known = (s: string): s is RequestStatus => REQUEST_STATUSES.some((x) => x.value === s);
  return m && known(m[1]) && known(m[2]) ? { from: m[1], to: m[2] } : null;
}

export const ENTITY_LABEL: Record<string, string> = {
  Customer: 'Πελάτης',
  Workflow: 'Workflow',
  Rule: 'Rule',
  Ruleset: 'Ruleset',
  WikiArticle: 'Άρθρο wiki',
  WikiField: 'Πεδίο wiki',
  CustomerRequest: 'Αίτημα πελάτη',
  Product: 'Προϊόν',
};

export const ENTITY_ROUTE: Record<string, string> = {
  Rule: 'rules',
  Ruleset: 'rulesets',
  Workflow: 'workflows',
  WikiArticle: 'wiki',
};

export function describeAction(action: string) {
  if (action === 'create') return 'Δημιουργία';
  if (action === 'update') return 'Αλλαγή στοιχείων';
  if (action === 'archive') return 'Διαγραφή (αρχειοθέτηση)';
  if (action === 'restore') return 'Επαναφορά';
  if (parseStatusAction(action)) return 'Αλλαγή status';
  if (action.startsWith('delete') && !action.startsWith('delete step ')) return `Διαγραφή${action.slice(6)}`;
  const v = /^version (\d+)$/.exec(action);
  if (v) return `Νέα έκδοση v${v[1]}`;
  const step = /^(add|update|delete) step "(.*)"$/.exec(action);
  if (step) return `${{ add: 'Νέο βήμα', update: 'Αλλαγή βήματος', delete: 'Διαγραφή βήματος' }[step[1]]} «${step[2]}»`;
  if (action.startsWith('add transition')) return 'Νέα μετάβαση';
  const transition = /^update transition "(.*)"$/.exec(action);
  if (transition) return `Αλλαγή ρόλων «${transition[1]}»`;
  if (action === 'import markdown') return 'Ενημέρωση από md';
  if (action === 'import myclaim') return 'Ενημέρωση από myClaim';
  if (action === 'description update') return 'Αλλαγή περιγραφής';
  if (action === 'description clear') return 'Διαγραφή περιγραφής';
  const product = /^product (add|remove) "(.*)"$/.exec(action);
  if (product) return `${product[1] === 'add' ? 'Προσθήκη' : 'Αφαίρεση'} προϊόντος «${product[2]}»`;
  return action;
}
