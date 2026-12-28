// Αρχείο εξαγωγής του σελιδοδείκτη -> rules και rulesets του portal. Καθαρές συναρτήσεις, χωρίς βάση.
import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';
import { MAX } from '../common/limits';
import type { MyclaimEnv, RuleAction, RuleBranch } from '../db/schema';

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
  /** ενέργειες «Apply Rule»: id ενέργειας -> myClaim id του rule που καλεί (το id του portal βρίσκεται στην εισαγωγή) */
  ruleRefs: Record<string, string>;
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
  /**
   * Σε ποια workflows του myClaim τρέχει: ALL = όλα, INCLUDE = μόνο στα ids, EXCLUDE = όλα εκτός από τα ids.
   * null = άγνωστη ρύθμιση, οπότε η σύνδεση με statuses γίνεται με το χέρι.
   */
  workflowScope: { mode: 'ALL' | 'INCLUDE' | 'EXCLUDE'; workflows: { id: string; name: string | null }[] } | null;
  extra: Json;
  error: string | null;
}
export interface MappedTransition { from: string; to: string; roles: string[]; label: string | null }
export interface MappedWorkflow {
  myclaimId: string;
  name: string;
  /** με σειρά ροής: πρώτα όσα ξεκινούν (π.χ. «Καταχωρημένο»), μετά όσα ακολουθούν */
  statuses: { id: string; name: string }[];
  transitions: MappedTransition[];
}
/** Σε ποιο περιβάλλον πάει κάθε myClaim. Ο σελιδοδείκτης γράφει το host στο αρχείο. */
const HOST_ENV = new Map<string, MyclaimEnv>([['www.dat.de', 'prod'], ['gold.dat.de', 'test']]);

export interface MyclaimFile {
  env: MyclaimEnv;
  customerNumber: string; exportedAt: string | null; warnings: string[];
  rules: MappedRule[]; rulesets: MappedRuleset[]; workflows: MappedWorkflow[];
}

const isObj = (v: unknown): v is Json => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/** Το myClaim στέλνει τα κενά ως {}. */
const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (typeof v === 'object' && Object.keys(v as object).length === 0);
const str = (v: unknown): string => (isEmpty(v) ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
const compact = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => !isEmpty(v) && v !== false));

/** Ονόματα πεδίων από το myClaim (ConditionFields): οντότητα -> τίτλος και πεδία. Όσα λείπουν μένουν με τον κωδικό τους. */
export interface FieldName { title: string; list?: Record<string, string> }
export interface EntityName { title: string; fields: Record<string, FieldName>; aggregated?: Record<string, FieldName> }
export interface ConditionNames {
  entities: Map<string, EntityName>;
  /** πηγές ομάδων της συνθήκης, π.χ. «Attachment» -> «Συνημμένα» */
  groups: Map<string, EntityName>;
  statuses: Map<string, string>;
}
const NO_NAMES: ConditionNames = { entities: new Map(), groups: new Map(), statuses: new Map() };

// Τελεστές του myClaim στα ελληνικά· όποιος δεν είναι εδώ μένει όπως ήρθε.
const OPERATORS: Record<string, string> = {
  in: 'σε', notIn: 'όχι σε', equal: '=', notEqual: '≠', greater: '>', greaterEqual: '≥', lesser: '<', lesserEqual: '≤',
  isNull: 'είναι κενό', isNotNull: 'δεν είναι κενό',
};
const JOIN: Record<string, string> = { and: 'ΚΑΙ', or: 'Ή' };

/**
 * Συνθήκη σε αναγνώσιμο κείμενο, ένας όρος ανά γραμμή: «πεδίο⇥τελεστής⇥τιμή», με «ΚΑΙ⇥» / «Ή⇥» μπροστά
 * και δύο κενά εσοχή ανά παρένθεση. Το web το δείχνει με χρώματα· ως κείμενο διαβάζεται κι έτσι.
 * Ό,τι δεν αναγνωρίζεται μένει JSON, ώστε να μη χαθεί.
 */
export function conditionText(condition: unknown, names: ConditionNames = NO_NAMES): string {
  if (isEmpty(condition)) return '';
  const c = condition as Json;
  const keys = Object.keys(c);
  if (!isObj(condition) || !Array.isArray(c.filter) || keys.some((k) => k !== 'filter' && k !== 'groups')) return JSON.stringify(condition);
  const groupDefs = Array.isArray(c.groups) ? c.groups : [];
  if (c.groups !== undefined && (!Array.isArray(c.groups) || !groupDefs.every((g) => isObj(g) && typeof g.name === 'string' && typeof g.source === 'string'))) {
    return JSON.stringify(condition);
  }
  /** όνομα ομάδας -> πηγή (π.χ. «ΦΩΤΟ» -> «Attachment») */
  const sources = new Map(groupDefs.map((g) => [str((g as Json).name), str((g as Json).source)] as const));
  const lines: string[] = [];

  const fieldOf = (o: Json, source: string | null): { label: string; def?: FieldName; status: boolean } => {
    const field = str(o.field);
    if (typeof o.group === 'string') {
      const def = names.groups.get(sources.get(o.group) ?? '');
      const f = def?.aggregated?.[field] ?? def?.fields[field];
      return { label: `${o.group} › ${f?.title ?? field}`, def: f, status: false };
    }
    if (typeof o.entity === 'string') {
      const def = names.entities.get(o.entity);
      const f = def?.fields[field];
      return { label: def || f ? `${def?.title ?? o.entity} › ${f?.title ?? field}` : `${o.entity}.${field}`, def: f, status: o.entity === 'Claim' && field === 'status' };
    }
    const f = source ? names.groups.get(source)?.fields[field] : undefined;
    return { label: f?.title ?? field, def: f, status: false };
  };
  const isField = (o: unknown): o is Json => isObj(o) && typeof o.field === 'string' && Object.keys(o).every((k) => ['field', 'entity', 'group'].includes(k));
  const isConstant = (o: unknown): o is Json => isObj(o) && 'constant' in o && Object.keys(o).every((k) => k === 'constant' || k === 'type');
  const value = (o: unknown, left: { def?: FieldName; status: boolean }, source: string | null): string => {
    if (isField(o)) return fieldOf(o, source).label;
    if (!isConstant(o)) return JSON.stringify(o);
    const one = (v: unknown) => {
      if (typeof v === 'boolean') return v ? 'ναι' : 'όχι';
      const s = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '');
      if (left.status) return names.statuses.get(s) ?? left.def?.list?.[s] ?? `myClaim #${s}`;
      return left.def?.list?.[s] ?? (s === '' ? '«»' : s);
    };
    return (Array.isArray(o.constant) ? o.constant : [o.constant]).map(one).join(', ');
  };
  const isNode = (n: unknown): n is Json & { operator: string; operands: unknown[] } =>
    isObj(n) && typeof n.operator === 'string' && Array.isArray(n.operands) && Object.keys(n).length === 2;
  const isJoin = (n: unknown): n is Json & { operator: string; operands: unknown[] } => isNode(n) && n.operator in JOIN && n.operands.length > 0;

  const emit = (n: unknown, depth: number, join: string | null, source: string | null) => {
    const pad = '  '.repeat(depth);
    const pre = join ? `${join}\t` : '';
    if (isJoin(n)) {
      if (n.operands.length === 1) return emit(n.operands[0], depth, join, source);
      lines.push(`${pad}${pre}(`);
      list(n.operator, n.operands, depth + 1, source);
      lines.push(`${pad})`);
      return;
    }
    if (!isNode(n) || !n.operands.length || !(isField(n.operands[0]) || isConstant(n.operands[0]))) {
      lines.push(`${pad}${pre}${JSON.stringify(n)}`);
      return;
    }
    // αριστερά συνήθως πεδίο· σπάνια σταθερά (π.χ. «1 = 1», πάντα αληθές)
    const left = isField(n.operands[0]) ? fieldOf(n.operands[0], source) : { label: value(n.operands[0], { status: false }, source), status: false };
    const right = n.operands.slice(1).map((o) => value(o, left, source)).join(', ');
    lines.push(`${pad}${pre}${[left.label, OPERATORS[n.operator] ?? n.operator, right].filter(Boolean).join('\t')}`);
  };
  /** τα μέλη ενός ΚΑΙ / Ή: όμοια φωλιασμένα ενώνονται, διαφορετικά μπαίνουν σε παρένθεση */
  const list = (op: string, items: unknown[], depth: number, source: string | null) => {
    const flat = items.flatMap((x) => (isJoin(x) && x.operator === op ? x.operands : [x]));
    flat.forEach((x, i) => emit(x, depth, i ? JOIN[op] : null, source));
  };
  /** ένα φίλτρο (λίστα όρων με ΚΑΙ)· αν είναι ένα μόνο ΚΑΙ / Ή, χωρίς παρένθεση */
  const top = (filter: unknown[], depth: number, source: string | null) =>
    filter.length === 1 && isJoin(filter[0]) ? list(filter[0].operator, filter[0].operands, depth, source) : list('and', filter, depth, source);

  for (const g of groupDefs as Json[]) {
    const source = str(g.source);
    const filter = Array.isArray(g.filter) ? g.filter : [];
    lines.push(`Ομάδα «${str(g.name)}»: ${names.groups.get(source)?.title ?? source}${filter.length ? ', όπου' : ''}`);
    top(filter, 1, source);
  }
  if (groupDefs.length && c.filter.length) lines.push('');
  top(c.filter, 0, null);
  return lines.join('\n');
}

export interface MyclaimStatus { id: string; name: string | null }
/** id -> όνομα. Τα έτοιμα statuses του myClaim (π.χ. «Έκλεισε») δεν είναι στη λίστα, οπότε μένουν με τον αριθμό τους. */
type StatusNames = Map<string, string>;
/** Ονόματα από το ίδιο αρχείο: statuses, workflows (από τη λίστα του myClaim) και rules. */
interface Names {
  statuses: StatusNames; workflows: Map<string, string>; rules: Map<string, string>; fields: ConditionNames;
  /** παράμετρος ενέργειας -> τιμή -> όνομα, από τις λίστες του myClaim (π.χ. customTagsOfClaim -> 2203 -> «…») */
  options: Map<string, Map<string, string>>;
}

const listOf = (v: unknown) => (Array.isArray(v) ? v : [v]).map(str).filter(Boolean);

// Ενέργειες που δείχνονται ως «παράμετρος – τιμή», με τη σειρά που θέλουμε. required: χωρίς αυτήν μένει το JSON.
const FORMS: { strategy: RegExp; required: string; labels: Record<string, string> }[] = [
  // όπως στο παράθυρο «Επεξεργασία παραμέτρων» του myClaim
  { strategy: /^CustomTagStrategy/, required: 'customTagsOfClaim', labels: { customTagsOfClaim: 'Χαρακτηριστικά', CustomerRole: 'Ρόλοι πελατών', add_remove_replace: 'Λειτουργία' } },
  { strategy: /^SendEmailStrategy$/, required: 'emailTemplateId', labels: { emailTemplateId: 'Πρότυπο email', to: 'Προς', cc: 'CC', bcc: 'BCC' } },
  { strategy: /^ShowMessageStrategy$/, required: 'message', labels: { MessageMode: 'Εμφάνιση', MessageType: 'Τύπος', icon: 'Εικονίδιο', title: 'Τίτλος', message: 'Μήνυμα' } },
];

const roleName = (r: string) => (r === 'INSURANCE' ? 'Ασφαλιστική εταιρεία' : ROLES[r] ?? r);
const MESSAGE_TYPES: Record<string, string> = { error: 'Σφάλμα', warning: 'Προειδοποίηση', info: 'Πληροφορία' };
const RECIPIENTS: Record<string, string> = { COMPANY: 'εταιρεία', USERS: 'χρήστες' };

/** Τιμή παραμέτρου όπως τη διαβάζει άνθρωπος. Ό,τι δεν ξέρουμε μένει όπως ήρθε, οι σκέτοι αριθμοί ως «myClaim #id». */
function paramValue(key: string, v: string, options: Names['options']): string {
  const named = options.get(key)?.get(v);
  if (named) return named;
  switch (key) {
    case 'CustomerRole': return roleName(v);
    case 'MessageType': return MESSAGE_TYPES[v] ?? v;
    case 'add_remove_replace': return v === '0' ? 'Προσθήκη' : `myClaim #${v}`;
    case 'customTagsOfClaim': case 'emailTemplateId': return `myClaim #${v}`;
    case 'to': case 'cc': case 'bcc': {
      // «EXPERT:COMPANY» -> «Πραγματογνώμονας (εταιρεία)»· οι διευθύνσεις μένουν όπως είναι
      const m = /^([A-Z_]+):([A-Z_]+)$/.exec(v.trim());
      return m ? `${roleName(m[1])} (${RECIPIENTS[m[2]] ?? m[2]})` : v.trim();
    }
    default: return v;
  }
}

/** «παράμετρος⇥τιμή» ανά γραμμή· οι επόμενες γραμμές μιας τιμής ξεκινούν με ⇥. Τα κενά και τα «false» δεν γράφονται. */
function paramsText(params: Json, labels: Record<string, string>, options: Names['options']): string {
  return [...Object.keys(labels), ...Object.keys(params).filter((k) => !(k in labels))]
    .filter((k) => !isEmpty(params[k]) && params[k] !== false)
    .map((k) => {
      const value = listOf(params[k]).map((v) => paramValue(k, v, options)).join(', ');
      return `${labels[k] ?? k}\t${value.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/\n/g, '\n\t')}`;
    })
    .join('\n');
}

function mapAction(raw: unknown, branch: RuleBranch, seen: Map<string, number>, names: Names): { action: RuleAction; options: Json; ref?: string } {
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
    const codes = listOf(http_methods);
    const methods = names.options.get('http_methods');
    const named = codes.length > 0 && codes.every((c) => methods?.has(c));
    return {
      action: {
        ...base, typeName: 'Call Up URL', layout: 'http',
        // χωρίς τα ονόματα από το αρχείο δεν ξέρουμε τι σημαίνει κάθε κωδικός (π.χ. 2), οπότε δεν μαντεύουμε
        method: named ? codes.map((c) => methods!.get(c)).join(', ') : codes.length ? `myClaim #${codes.join(', #')}` : undefined,
        url: str(url), headers: str(http_header), request: str(requestParams), response: str(responseMap),
      },
      options: compact({ ...flags, ...rest, ...(named ? { http_methods } : {}) }),
    };
  }
  const typeName = strategy.replace(/(.)Strategy$/, '$1');
  // ο κώδικας που γράφει στα πεδία του προτύπου, όπως τον δείχνει ο editor του myClaim· το πρότυπο με το όνομά του
  if (strategy === 'SaveTemplateFieldsStrategy' && typeof values.valueToStore === 'string') {
    const { valueToStore, identifier: _title, ...rest } = values;
    const id = str(values.templateId);
    const name = names.fields.entities.get(`FieldSet.${id}`)?.title;
    return {
      action: { ...base, typeName, layout: 'code', content: valueToStore, description: id ? `Πρότυπο: ${name ? `${name} (${id})` : `myClaim #${id}`}` : undefined },
      options: compact({ ...flags, ...rest }),
    };
  }
  // ενέργειες που το myClaim δείχνει ως φόρμα: παράμετροι με ονόματα· οι αρχικές τιμές μένουν στις επιλογές της ενέργειας
  const form = FORMS.find((f) => f.strategy.test(strategy));
  if (form && !isEmpty(values[form.required])) {
    const { identifier: _title, ...params } = values;
    return {
      action: { ...base, typeName, layout: 'text', content: paramsText(params, form.labels, names.options) },
      options: compact({ ...flags, ...params }),
    };
  }
  if (typeName === 'SetStatus' && !isEmpty(values.setStatus)) {
    const targets = (Array.isArray(values.setStatus) ? values.setStatus : [values.setStatus]).map(str);
    return {
      action: { ...base, typeName: 'Change Status', layout: 'status', statusName: targets.map((id) => names.statuses.get(id) ?? `myClaim #${id}`).join(', ') },
      options: compact({ ...flags, ...values }),
    };
  }
  // το workflow ως όνομα· το id μένει στις επιλογές της ενέργειας
  if (strategy === 'workflow' && /^\d{1,20}$/.test(str(values.workflowId))) {
    const id = str(values.workflowId);
    const name = names.workflows.get(id);
    return {
      action: { ...base, typeName: 'Change Workflow', layout: 'text', content: name ? `«${name}» (myClaim workflow ${id})` : `myClaim workflow ${id} (δεν είναι στη λίστα workflows του πελάτη)` },
      options: compact({ ...flags, ...values }),
    };
  }
  // ένα rule: κάρτα «Apply Rule»· το rule του portal (link) το βρίσκει η εισαγωγή από το myClaim id
  const called = (Array.isArray(values.rule) ? values.rule : [values.rule]).map(str).filter((x) => /^\d{1,20}$/.test(x));
  if (typeName === 'ApplyRule' && called.length === 1) {
    return {
      action: { ...base, typeName: 'Apply Rule', layout: 'rule_ref', targetRuleName: names.rules.get(called[0]) ?? `myClaim rule ${called[0]}` },
      options: compact({ ...flags, ...values }),
      ref: called[0],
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
      over(`Ενέργεια ${i + 1}, περιγραφή`, a.description, MAX.text),
      over(`Ενέργεια ${i + 1}, status`, a.statusName, MAX.short),
      over(`Ενέργεια ${i + 1}, μέθοδος`, a.method, MAX.short),
      over(`Ενέργεια ${i + 1}, URL`, a.url, MAX.url),
      ...[a.headers, a.request, a.response, a.content].map((v) => over(`Ενέργεια ${i + 1}`, v, MAX.long)),
    ]),
  ].find(Boolean) ?? null;
}

function mapRule(raw: unknown, names: Names): MappedRule {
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
    triggerCondition: conditionText(r.condition, names.fields),
    actions: mapped.map((m) => m.action),
    ruleRefs: Object.fromEntries(mapped.filter((m) => m.ref).map((m) => [m.action.id, m.ref!])),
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

// Ρόλοι του myClaim στα ελληνικά, όπως γράφονται στα workflows του portal. Όποιος δεν είναι εδώ μένει όπως ήρθε.
const ROLES: Record<string, string> = { INSURANCE: 'Ασφαλιστική', EXPERT: 'Πραγματογνώμονας', REPAIRER: 'Συνεργείο' };
const MAX_ROLES = 20;

/**
 * Workflows από τα statuses: κάθε status λέει από πού έρχεται (parents) και πού πάει (children), ανά workflow και με ρόλους.
 * Η ίδια μετάβαση εμφανίζεται και στα δύο άκρα της, οπότε μετράει μία φορά. own: τα statuses του πελάτη (η λίστα του αρχείου).
 */
function mapWorkflows(details: unknown[], workflowNames: Map<string, string>, names: StatusNames, own: Set<string>): MappedWorkflow[] {
  const byWorkflow = new Map<string, Map<string, MappedTransition>>();
  // τύπος status του myClaim: opened = αρχή, closed = τέλος
  const types = new Map<string, string>();
  // statuses που ξέρουμε: του πελάτη και τα κοινά του myClaim (έρχονται με τα στοιχεία τους στο αρχείο)
  const known = new Set(own);
  for (const raw of details) if (isObj(raw) && str(raw.id)) known.add(str(raw.id));
  for (const raw of details) {
    if (!isObj(raw)) continue;
    const self = str(raw.id);
    if (self && str(raw.statusType)) types.set(self, str(raw.statusType));
    const links = [
      ...(Array.isArray(raw.parents) ? raw.parents : []).map((p) => [p, 'parent'] as const),
      ...(Array.isArray(raw.children) ? raw.children : []).map((c) => [c, 'child'] as const),
    ];
    for (const [l, kind] of links) {
      if (!isObj(l)) continue;
      const wf = str(l.workflow_id);
      const other = str(l.status_id);
      if (!/^\d{1,20}$/.test(wf) || !/^\d{1,20}$/.test(other) || !self) continue;
      if (!names.has(other) && str(l.name)) names.set(other, str(l.name).trim());
      if (!types.has(other) && str(l.statusType)) types.set(other, str(l.statusType));
      const [from, to] = kind === 'child' ? [self, other] : [other, self];
      // κοινό workflow (π.χ. «Προεπιλογή»): οι μεταβάσεις προς statuses άλλων πελατών δεν είναι του πελάτη
      if (!known.has(from) || !known.has(to)) continue;
      const edges = byWorkflow.get(wf) ?? byWorkflow.set(wf, new Map()).get(wf)!;
      const roles = (Array.isArray(l.roles) ? l.roles : []).map(str).filter(Boolean).map((r) => ROLES[r] ?? r).slice(0, MAX_ROLES);
      const label = l.actionButton === true && str(l.actionButtonText).trim() ? str(l.actionButtonText).trim().slice(0, MAX.short) : null;
      const key = `${from}>${to}`;
      const old = edges.get(key);
      edges.set(key, { from, to, roles: [...new Set([...(old?.roles ?? []), ...roles])], label: old?.label ?? label });
    }
  }
  // τα κοινά statuses (π.χ. «Καταχωρημένο») φέρνουν και workflows άλλων πελατών: μένουν μόνο όσα αγγίζουν statuses του πελάτη
  return [...byWorkflow].filter(([, edges]) => [...edges.values()].some((t) => own.has(t.from) || own.has(t.to))).map(([id, edges]) => {
    const transitions = [...edges.values()];
    // σειρά: πρώτα τα opened, μετά κατά πλάτος (από όσα δεν έχουν εισερχόμενη μετάβαση), τα closed πάντα στο τέλος
    const ids = [...new Set(transitions.flatMap((t) => [t.from, t.to]))];
    const opened = ids.filter((s) => types.get(s) === 'opened');
    const closed = ids.filter((s) => types.get(s) === 'closed');
    const incoming = new Set(transitions.filter((t) => t.from !== t.to).map((t) => t.to));
    const order: string[] = [...opened];
    const seen = new Set<string>();
    for (const start of [...opened, ...ids.filter((s) => !incoming.has(s)), ...ids]) {
      const q = [start];
      while (q.length) {
        const s = q.shift()!;
        if (seen.has(s) || closed.includes(s)) continue;
        seen.add(s);
        if (!order.includes(s)) order.push(s);
        q.push(...transitions.filter((t) => t.from === s).map((t) => t.to));
      }
    }
    order.push(...closed);
    return {
      myclaimId: id,
      name: (workflowNames.get(id) ?? `myClaim workflow ${id}`).slice(0, MAX.short),
      statuses: order.map((s) => ({ id: s, name: (names.get(s) ?? `myClaim #${s}`).slice(0, MAX.short) })),
      transitions,
    };
  });
}

function scopeOf(mode: unknown, ids: unknown, workflowNames: Map<string, string>): MappedRuleset['workflowScope'] {
  const m = str(mode);
  const list = (Array.isArray(ids) ? ids : []).map(str).filter((x) => /^\d{1,20}$/.test(x));
  if (m === 'ALL') return { mode: 'ALL', workflows: [] };
  if ((m === 'INCLUDE' || m === 'EXCLUDE') && list.length) return { mode: m, workflows: list.map((id) => ({ id, name: workflowNames.get(id) ?? null })) };
  return null;
}

function mapRuleset(raw: unknown, names: StatusNames, workflowNames: Map<string, string>): MappedRuleset {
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
    workflowScope: scopeOf(ignoreWorkflows, isObj(raw) ? raw.workflow_ids : undefined, workflowNames),
    extra: { active: active === true, ...compact({ statuses: statusList, events, ...rest }) },
    error: null,
  };
  if (!Array.isArray(rules)) r.error = 'Λείπουν τα rules του από το αρχείο';
  else if (r.ruleIds.some((x) => !/^\d{1,20}$/.test(x))) r.error = 'Έχει rules σε άγνωστη μορφή';
  else if (!r.name) r.error = 'Δεν έχει όνομα';
  else if ([r.name, ...Object.values(r.settings)].some((v) => typeof v === 'string' && v.length > MAX.short) || r.event.length > MAX.text) r.error = 'Κάποιο πεδίο είναι πολύ μεγάλο';
  return r;
}

/** Τα ονόματα πεδίων του αρχείου (έκδοση 4). Μόνο κείμενα· ό,τι άλλο αγνοείται. */
function fieldNames(raw: unknown): Omit<ConditionNames, 'statuses'> {
  const text = (v: unknown, max: number = MAX.short) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const fieldsOf = (v: unknown): Record<string, FieldName> => {
    const out: Record<string, FieldName> = {};
    if (!isObj(v)) return out;
    for (const [k, f] of Object.entries(v).slice(0, 2000)) {
      const title = isObj(f) ? text(f.title) : null;
      if (!title) continue;
      const list = isObj(f) && isObj(f.list)
        ? Object.fromEntries(Object.entries(f.list).slice(0, 2000).map(([id, n]) => [id, text(n)] as const).filter((e): e is [string, string] => e[1] !== null))
        : {};
      out[k] = Object.keys(list).length ? { title, list } : { title };
    }
    return out;
  };
  const entitiesOf = (v: unknown) => new Map(
    (isObj(v) ? Object.entries(v).slice(0, 2000) : [])
      .filter((e): e is [string, Json] => isObj(e[1]) && text(e[1].title) !== null)
      .map(([k, e]) => [k, { title: text(e.title)!, fields: fieldsOf(e.fields), aggregated: fieldsOf(e.aggregated) }] as const),
  );
  const r = isObj(raw) ? raw : {};
  return { entities: entitiesOf(r.entities), groups: entitiesOf(r.groups) };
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
  if (![3, 4, 5].includes(data.version as number) || !Array.isArray(data.statuses) || !Array.isArray(data.statusDetails)) {
    throw new BadRequestException('Το αρχείο είναι από παλιό σελιδοδείκτη. Σύρε ξανά τον σελιδοδείκτη από εδώ και κάνε νέα εξαγωγή.');
  }
  // μέχρι την v4 ο σελιδοδείκτης έτρεχε μόνο στο www.dat.de και δεν έγραφε host
  const host = data.host === undefined && data.version !== 5 ? 'www.dat.de' : str(data.host);
  const env = HOST_ENV.get(host);
  if (!env) throw new BadRequestException(`Άγνωστο περιβάλλον myClaim: ${host.slice(0, 100) || '(λείπει)'}.`);
  const names: StatusNames = new Map(data.statuses.filter(isObj).map((s) => [str(s.id), str(s.name).trim()] as const).filter(([id, name]) => id && name));
  const rawRulesets = Array.isArray(data.rulesets) ? data.rulesets : [];
  if (data.rules.length > MAX_RULES || rawRulesets.length > MAX_RULES) throw new BadRequestException(`Το αρχείο έχει πάνω από ${MAX_RULES} rules ή rulesets.`);
  const own = new Set(names.keys());
  // και τα έτοιμα statuses του myClaim (π.χ. «Έκλεισε»), που δεν είναι στη λίστα αλλά έρχονται με τις λεπτομέρειες
  for (const d of data.statusDetails.filter(isObj)) if (str(d.id) && str(d.name).trim() && !names.has(str(d.id))) names.set(str(d.id), str(d.name).trim());
  const workflowNames = new Map((Array.isArray(data.workflows) ? data.workflows : []).filter(isObj).map((w) => [str(w.id), str(w.name).trim()] as const).filter(([id, n]) => id && n));
  const workflows = mapWorkflows(data.statusDetails, workflowNames, names, own);
  if (workflows.length > MAX_RULES) throw new BadRequestException(`Το αρχείο έχει πάνω από ${MAX_RULES} workflows.`);
  const ruleNames = new Map(data.rules.filter(isObj).map((r) => [str(r.id), str(r.name).trim()] as const).filter(([id, n]) => id && n));
  const fields = { ...fieldNames(data.conditionFields), statuses: names };
  const options = new Map(Object.entries(isObj(data.listOptions) ? data.listOptions : {}).slice(0, 100).map(([key, list]) => [
    key,
    new Map(Object.entries(isObj(list) ? list : {}).slice(0, 2000)
      .filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== '').map(([id, n]) => [id, n.trim().slice(0, MAX.short)] as const)),
  ] as const));
  const rules = data.rules.map((r) => mapRule(r, { statuses: names, workflows: workflowNames, rules: ruleNames, fields, options }));
  const rulesets = rawRulesets.map((r) => mapRuleset(r, names, workflowNames));
  for (const list of [rules, rulesets]) {
    if (new Set(list.map((r) => r.myclaimId)).size !== list.length) throw new BadRequestException('Το αρχείο έχει το ίδιο rule ή ruleset δύο φορές.');
  }
  return {
    env,
    customerNumber: str(data.customerNumber),
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : null,
    warnings: (Array.isArray(data.warnings) ? data.warnings : []).filter((w): w is string => typeof w === 'string').slice(0, 100),
    rules,
    rulesets,
    workflows,
  };
}
