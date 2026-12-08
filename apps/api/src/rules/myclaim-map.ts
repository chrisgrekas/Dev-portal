// Αρχείο εξαγωγής του σελιδοδείκτη -> rules και rulesets του portal. Καθαρές συναρτήσεις, χωρίς βάση.
import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';
import { MAX } from '../common/limits';
import type { RuleAction, RuleBranch } from '../db/schema';

export const MYCLAIM_FORMAT = 'devportal-myclaim-rules';
const MAX_RULES = 1000;
const MAX_ACTIONS = 100; // ίδιο με το RuleActionDto

type Json = Record<string, unknown>;
export interface MappedRule {
  myclaimId: string;
  name: string;
  active: boolean;
  triggerCondition: string;
  actions: RuleAction[];
  /** πάει στο rules.extra.myclaim: ό,τι δεν έχει δικό του πεδίο στο portal */
  extra: Json;
  /** γιατί δεν μπορεί να περαστεί */
  error: string | null;
}
export interface RulesetSettings {
  network: string | null; triggerType: string | null; moment: string | null; validFor: string | null; library: string | null;
  workflows: string | null; triggeringRoles: string | null;
  clearTrafficLight: boolean; relevantForInvoicing: boolean; automatic: boolean; applyOnlyOnValidStatus: boolean;
}
export interface MappedRuleset {
  myclaimId: string;
  name: string;
  active: boolean;
  settings: RulesetSettings;
  /** events του myClaim ως κείμενο ('' = κανένα) */
  event: string;
  /** myClaim ids, με τη σειρά εκτέλεσης */
  ruleIds: string[];
  statuses: MyclaimStatus[];
  /** ισχύει σε όλα τα workflows, άρα τα statuses μπορούν να συνδεθούν με το όνομα */
  allWorkflows: boolean;
  extra: Json;
  error: string | null;
}
export interface MyclaimFile {
  customerNumber: string; exportedAt: string | null; warnings: string[]; rules: MappedRule[]; rulesets: MappedRuleset[];
}

const isObj = (v: unknown): v is Json => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/** Το myClaim στέλνει τα κενά ως {}. */
const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (typeof v === 'object' && Object.keys(v as object).length === 0);
const str = (v: unknown): string => (isEmpty(v) ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
const compact = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => !isEmpty(v) && v !== false));

/** Συνθήκη σε αναγνώσιμο κείμενο· ό,τι δεν αναγνωρίζεται μένει JSON, ώστε να μη χαθεί. */
export function conditionText(condition: unknown): string {
  const operand = (o: unknown): string => {
    if (!isObj(o)) return str(o);
    if (typeof o.field === 'string') return Object.keys(o).every((k) => k === 'field' || k === 'entity')
      ? [str(o.entity), o.field].filter(Boolean).join('.') : JSON.stringify(o);
    if (typeof o.operator === 'string') return `(${node(o)})`;
    return JSON.stringify(o);
  };
  const node = (n: unknown): string => {
    if (!isObj(n) || typeof n.operator !== 'string' || !Array.isArray(n.operands) || Object.keys(n).length !== 2) return JSON.stringify(n);
    const parts = n.operands.map(operand);
    if (/^(and|or)$/i.test(n.operator)) return parts.join(` ${n.operator.toUpperCase()} `);
    return [parts[0], n.operator, parts.slice(1).join(', ')].filter(Boolean).join(' ');
  };
  if (isEmpty(condition)) return '';
  const c = condition as Json;
  if (!Array.isArray(c.filter) || Object.keys(c).length !== 1) return JSON.stringify(condition);
  return c.filter.map(node).join('\n');
}

export interface MyclaimStatus { id: string; name: string | null }
/** id -> όνομα. Τα έτοιμα statuses του myClaim (π.χ. «Έκλεισε») δεν είναι στη λίστα, οπότε μένουν με τον αριθμό τους. */
type StatusNames = Map<string, string>;

function mapAction(raw: unknown, branch: RuleBranch, seen: Map<string, number>, names: StatusNames): { action: RuleAction; options: Json } {
  const a = isObj(raw) ? raw : {};
  const { automatedStrategy, params, ...flags } = a;
  const p = isObj(params) ? params : {};
  const values = isObj(p.values) ? p.values : {};
  const strategy = str(automatedStrategy) || 'Unknown';
  const title = str(values.identifier);
  // id από το περιεχόμενο και όχι από τη θέση: αν μπει ενέργεια στην αρχή, οι υπόλοιπες κρατούν το id τους
  const hash = createHash('sha256').update(JSON.stringify([branch, strategy, title])).digest('hex').slice(0, 12);
  const nth = (seen.get(hash) ?? 0) + 1;
  seen.set(hash, nth);
  const base = { id: `mc-${hash}-${nth}`, branch, title };

  if (strategy === 'CallUrlStrategy') {
    const { url, http_methods, http_header, requestParams, responseMap, identifier: _title, ...rest } = values;
    const codes = (Array.isArray(http_methods) ? http_methods : [http_methods]).map(str).filter(Boolean);
    return {
      action: {
        ...base, typeName: 'Call Up URL', layout: 'http',
        // δεν ξέρουμε τι σημαίνει κάθε κωδικός (π.χ. 2), οπότε δεν μαντεύουμε
        method: codes.length ? `myClaim #${codes.join(', #')}` : undefined,
        url: str(url), headers: str(http_header), request: str(requestParams), response: str(responseMap),
      },
      options: compact({ ...flags, ...rest }),
    };
  }
  const typeName = strategy.replace(/(.)Strategy$/, '$1');
  if (typeName === 'SetStatus' && !isEmpty(values.setStatus)) {
    const targets = (Array.isArray(values.setStatus) ? values.setStatus : [values.setStatus]).map(str);
    return {
      action: { ...base, typeName: 'Change Status', layout: 'status', statusName: targets.map((id) => names.get(id) ?? `myClaim #${id}`).join(', ') },
      options: compact({ ...flags, ...values }),
    };
  }
  return {
    action: { ...base, typeName, layout: 'code', content: JSON.stringify(isEmpty(values) ? p : values, null, 2) },
    options: compact(flags),
  };
}

function tooLong(r: MappedRule): string | null {
  const over = (what: string, v: string | undefined, max: number) => (v && v.length > max ? `${what}: πάνω από ${max} χαρακτήρες` : null);
  if (r.actions.length > MAX_ACTIONS) return `Πάνω από ${MAX_ACTIONS} ενέργειες`;
  return [
    over('Όνομα', r.name, MAX.short),
    over('Συνθήκη', r.triggerCondition, MAX.text),
    ...r.actions.flatMap((a, i) => [
      over(`Ενέργεια ${i + 1}, τύπος`, a.typeName, 80),
      over(`Ενέργεια ${i + 1}, τίτλος`, a.title, MAX.short),
      over(`Ενέργεια ${i + 1}, status`, a.statusName, MAX.short),
      over(`Ενέργεια ${i + 1}, μέθοδος`, a.method, MAX.short),
      over(`Ενέργεια ${i + 1}, URL`, a.url, MAX.url),
      ...[a.headers, a.request, a.response, a.content].map((v) => over(`Ενέργεια ${i + 1}`, v, MAX.long)),
    ]),
  ].find(Boolean) ?? null;
}

function mapRule(raw: unknown, names: StatusNames): MappedRule {
  const r = isObj(raw) ? raw : {};
  const myclaimId = str(r.id);
  if (!/^\d{1,20}$/.test(myclaimId)) throw new BadRequestException('Το αρχείο έχει rule χωρίς έγκυρο id.');
  const seen = new Map<string, number>();
  const list = (v: unknown, branch: RuleBranch) => (Array.isArray(v) ? v : []).map((a) => mapAction(a, branch, seen, names));
  const mapped = [...list(r.passed, 'pass'), ...list(r.failed, 'fail')];
  const rule: MappedRule = {
    myclaimId,
    name: str(r.name).trim(),
    active: r.active === true || r.active === 'true',
    triggerCondition: conditionText(r.condition),
    actions: mapped.map((m) => m.action),
    extra: {
      active: r.active === true || r.active === 'true',
      ...compact({ uuid: r.uuid, ownerId: r.owner_id, categories: r.categories, networkTypes: r.networkTypes, crossNetwork: r.crossNetwork }),
      ...compact({ actionOptions: Object.fromEntries(mapped.filter((m) => !isEmpty(m.options)).map((m) => [m.action.id, m.options])) }),
    },
    error: null,
  };
  // χωρίς αυτά τα πεδία δεν είναι απάντηση του GetRule: καλύτερα λάθος παρά άδειο rule
  if (!Array.isArray(r.passed) && !Array.isArray(r.failed)) rule.error = 'Λείπουν οι ενέργειες (passed / failed) από το αρχείο';
  else if (!rule.name) rule.error = 'Δεν έχει όνομα';
  else rule.error = tooLong(rule);
  return rule;
}

// Οι τιμές όπως τις γράφει η φόρμα «Set of rules» του myClaim. Όποια δεν είναι εδώ μένει όπως ήρθε.
const LABELS: Record<string, Record<string, string>> = {
  networkTypes: { DATHELLAS: 'DAT Hellas' },
  triggerType: { EVENT: 'triggered by an event' },
  eventMoment: { beforeAction: 'before the action', afterAction: 'after the action' },
  visibility: { PRIVATE: 'me' },
  category: { BASIC: 'Basic' },
  ignoreWorkflows: { ALL: 'Apply to all workflows' },
  triggeringRolesType: { ALL: 'All available roles' },
};

function mapRuleset(raw: unknown, names: StatusNames): MappedRuleset {
  const {
    id, name, active, rules, statuses, events, networkTypes, triggerType, eventMoment, visibility, category, ignoreWorkflows,
    triggeringRolesType, clearTrafficLight, accounting, triggeredOnStatus, onStatusesOnly, ...rest
  } = isObj(raw) ? raw : {};
  const myclaimId = str(id);
  if (!/^\d{1,20}$/.test(myclaimId)) throw new BadRequestException('Το αρχείο έχει ruleset χωρίς έγκυρο id.');
  const list = (v: unknown) => (Array.isArray(v) ? v.map(str) : []);
  const label = (field: string, v: unknown) =>
    (Array.isArray(v) ? v : [v]).map(str).filter(Boolean).map((x) => LABELS[field][x] ?? x).join(', ') || null;
  const statusList = list(statuses).map((x): MyclaimStatus => ({ id: x, name: names.get(x) ?? null }));
  const r: MappedRuleset = {
    myclaimId,
    name: str(name).trim(),
    active: active === true,
    settings: {
      network: label('networkTypes', networkTypes), triggerType: label('triggerType', triggerType), moment: label('eventMoment', eventMoment),
      validFor: label('visibility', visibility), library: label('category', category), workflows: label('ignoreWorkflows', ignoreWorkflows),
      triggeringRoles: label('triggeringRolesType', triggeringRolesType),
      clearTrafficLight: clearTrafficLight === true, relevantForInvoicing: accounting === true,
      automatic: triggeredOnStatus === true, applyOnlyOnValidStatus: onStatusesOnly === true,
    },
    event: list(events).join(', '),
    ruleIds: [...new Set(list(rules))],
    statuses: statusList,
    allWorkflows: ignoreWorkflows === 'ALL',
    extra: { active: active === true, ...compact({ statuses: statusList, events, ...rest }) },
    error: null,
  };
  if (!Array.isArray(rules)) r.error = 'Λείπουν τα rules του από το αρχείο';
  else if (r.ruleIds.some((x) => !/^\d{1,20}$/.test(x))) r.error = 'Έχει rules σε άγνωστη μορφή';
  else if (!r.name) r.error = 'Δεν έχει όνομα';
  else if ([r.name, ...Object.values(r.settings)].some((v) => typeof v === 'string' && v.length > MAX.short) || r.event.length > MAX.text) r.error = 'Κάποιο πεδίο είναι πολύ μεγάλο';
  return r;
}

export function parseMyclaimFile(buffer: Buffer): MyclaimFile {
  let data: unknown;
  try {
    // ο χαρακτήρας NUL δεν αποθηκεύεται στην Postgres
    data = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''), (_k, v) => (typeof v === 'string' ? v.replace(/\0/g, '') : v));
  } catch {
    throw new BadRequestException('Το αρχείο δεν είναι έγκυρο JSON.');
  }
  if (!isObj(data) || data.format !== MYCLAIM_FORMAT || !Array.isArray(data.rules)) {
    throw new BadRequestException('Δεν είναι αρχείο εξαγωγής από το myClaim.');
  }
  if (data.version !== 2 || !Array.isArray(data.statuses)) {
    throw new BadRequestException('Το αρχείο είναι από παλιό σελιδοδείκτη. Σύρε ξανά τον σελιδοδείκτη από εδώ και κάνε νέα εξαγωγή.');
  }
  const names: StatusNames = new Map(data.statuses.filter(isObj).map((s) => [str(s.id), str(s.name).trim()] as const).filter(([id, name]) => id && name));
  const rawRulesets = Array.isArray(data.rulesets) ? data.rulesets : [];
  if (data.rules.length > MAX_RULES || rawRulesets.length > MAX_RULES) throw new BadRequestException(`Το αρχείο έχει πάνω από ${MAX_RULES} rules ή rulesets.`);
  const rules = data.rules.map((r) => mapRule(r, names));
  const rulesets = rawRulesets.map((r) => mapRuleset(r, names));
  for (const list of [rules, rulesets]) {
    if (new Set(list.map((r) => r.myclaimId)).size !== list.length) throw new BadRequestException('Το αρχείο έχει το ίδιο rule ή ruleset δύο φορές.');
  }
  return {
    customerNumber: str(data.customerNumber),
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : null,
    warnings: (Array.isArray(data.warnings) ? data.warnings : []).filter((w): w is string => typeof w === 'string').slice(0, 100),
    rules,
    rulesets,
  };
}
