/* eslint-disable @typescript-eslint/no-explicit-any */
// Ο σελιδοδείκτης «Μεταφορά στο gold»: τρέχει μέσα στο gold.dat.de και δημιουργεί / ενημερώνει εκεί rules και rulesets
// από αρχείο εξαγωγής της παραγωγής (βλ. myclaimExport.ts). Γράφει ΜΟΝΟ στο gold και μόνο μετά από επιβεβαίωση.
//
// ΠΡΟΣΟΧΗ: και οι δύο συναρτήσεις γίνονται κείμενο με toString(), άρα δεν χρησιμοποιούν τίποτα έξω από αυτές.

type Json = Record<string, any>;
export interface Difference { label: string; before: string; after: string }
export interface External { id: string; label: string; value: any; side: 'passed' | 'failed'; index: number; strategy: string; param: string }
/** Τι κάνει ο επισκέπτης με κάθε id (επιστρέφει το νέο), με κάθε πεδίο προτύπου και με ό,τι δεν αναγνωρίζεται. */
export interface Visitor {
  ref: (kind: string, id: string) => string;
  field?: (templateId: string, field: string) => void;
  problem?: (text: string) => void;
}

/** Καθαρή λογική, χωρίς σελίδα και δίκτυο (tests: apps/api/test/myclaim-transfer.spec.ts). */
export function transferCore() {
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
  const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
  const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  const norm = (s: unknown) => String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('el');
  const empty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
  /** Ίδιο περιεχόμενο = ίδιο κείμενο: σταθερή σειρά κλειδιών, χωρίς τα κενά που άλλοτε στέλνει το myClaim και άλλοτε όχι. */
  const canon = (v: any): any => {
    if (Array.isArray(v)) return v.map(canon);
    if (!isObj(v)) return v;
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]).filter(([, x]) => !empty(x)));
  };
  const same = (a: any, b: any) => (empty(a) && empty(b)) || JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  const show = (v: any) => (empty(v) ? '—' : typeof v === 'string' ? v : JSON.stringify(canon(v), null, 1));
  const SIDES = ['passed', 'failed'] as const;

  /** Παράμετροι που δεν έχουν ποτέ id του myClaim. Ό,τι άλλο δεν είναι γνωστό σταματά το rule, αντί να περάσει λάθος id. */
  const PLAIN = ['BOOLEAN', 'CHECK_BOX', 'ENUM_TYPE', 'STRING', 'ICON', 'JS_EDITOR_WITH_DATASOURCES', 'JSON_EDITOR_WITH_DATASOURCES', 'JSON_DATA', 'CUSTOMER_ROLE', 'EMAIL_ADDRESS_FIELD'];
  const RESOURCE: Record<string, string> = { RULE: 'rule', STATUS: 'status', EMAIL_TEMPLATE: 'email' };

  /** Αντίγραφο του rule με κάθε id περασμένο από το v.ref. lists: τιμές ανά πεδίο συνθήκης, π.χ. '#Attachment.document_id'. */
  const visitRule = (rule: Json, lists: Record<string, Record<string, string>>, v: Visitor): Json => {
    const r = clone(rule);
    const problem = (t: string) => v.problem?.(t);
    // ο τύπος μένει όπως ήταν: αριθμός ή κείμενο. Ό,τι δεν έχει γίνει ακόμα αριθμός (νέο rule) μένει κείμενο
    const swap = (kind: string, x: any): any => {
      if (Array.isArray(x)) return x.map((y) => swap(kind, y));
      const to = v.ref(kind, String(x));
      return typeof x === 'number' && /^\d+$/.test(to) ? Number(to) : to;
    };
    const known = (n: Json, keys: string[]) => {
      const extra = Object.keys(n).filter((k) => !keys.includes(k) && !empty(n[k]));
      if (extra.length) problem(`Άγνωστη μορφή συνθήκης (${extra.join(', ')})`);
    };
    const walk = (n: any, own: string | null, groups: Record<string, string>) => {
      if (!isObj(n)) return problem('Άγνωστη μορφή συνθήκης');
      if (Array.isArray(n.operands)) {
        known(n, ['operator', 'operands']);
        const fields = n.operands.filter((o) => isObj(o) && typeof o.field === 'string');
        for (const c of n.operands.filter((o) => isObj(o) && 'constant' in o)) {
          for (const f of fields) {
            const key = `${f.entity ?? `#${f.group ? groups[f.group] : own}`}.${f.field}`;
            const values = list(Array.isArray(c.constant) ? c.constant : [c.constant]).filter((x) => !empty(x));
            const isStatus = key === 'Claim.status';
            const isId = values.some((x) => lists[key]?.[String(x)] !== undefined) || (/(_id|^status)$/.test(f.field) && values.some((x) => /^\d+$/.test(String(x))));
            if (!isStatus && !isId) continue;
            c.constant = swap(isStatus ? 'status' : `field:${key}`, c.constant);
            break;
          }
        }
        n.operands.forEach((o) => walk(o, own, groups));
        return;
      }
      if ('constant' in n) return known(n, ['constant', 'type']);
      if (typeof n.field !== 'string') return problem('Άγνωστη μορφή συνθήκης');
      known(n, ['field', 'entity', 'group']);
      const template = /^FieldSet\.(\d+)$/.exec(n.entity ?? '')?.[1];
      if (template) {
        v.field?.(template, n.field);
        n.entity = `FieldSet.${v.ref('template', template)}`;
      }
    };
    if (!empty(r.condition)) {
      known(r.condition, ['filter', 'groups']);
      const groups: Record<string, string> = Object.fromEntries(list(r.condition.groups).map((g) => [g?.name, g?.source]));
      for (const g of list(r.condition.groups)) {
        known(g, ['name', 'source', 'filter']);
        list(g.filter).forEach((n) => walk(n, g.source, groups));
      }
      list(r.condition.filter).forEach((n) => walk(n, null, groups));
    }
    for (const side of SIDES) {
      for (const a of list(r[side])) {
        for (const k of ['successRule_id', 'failureRule_id']) if (!empty(a[k])) a[k] = swap('rule', a[k]);
        const defs = new Map<string, Json>(list(a.params?.definitions).map((d) => [d?.key, d]));
        const values = a.params?.values ?? {};
        for (const [k, x] of Object.entries(values)) {
          if (empty(x)) continue;
          const d = defs.get(k);
          const type = String(d?.paramType ?? '');
          if (PLAIN.includes(type)) continue;
          if (type === 'TEMPLATE') values[k] = swap('template', x);
          else if (type === 'WORKFLOW') values[k] = swap('workflow', x);
          else if (type === 'LIST_CONFIG_RESOURCE' && RESOURCE[d!.configResourceType]) values[k] = swap(RESOURCE[d!.configResourceType], x);
          else if (type === 'LIST_SOURCE_TYPE') values[k] = swap(`option:${k}`, x);
          else problem(`Η παράμετρος «${k}» (${a.automatedStrategy}) δεν υποστηρίζεται στη μεταφορά`);
        }
      }
    }
    return r;
  };

  /** Ruleset με τα ids του περασμένα από το v.ref. */
  const visitRuleset = (ruleset: Json, v: Visitor): Json => {
    const r = clone(ruleset);
    const KNOWN = ['id', 'uuid', 'name', 'description', 'owner_id', 'active', 'rules', 'statuses', 'status_id', 'workflow_ids', 'events', 'accounting', 'asActionButton', 'actionButtonName',
      'billingRoles', 'billingType', 'category', 'clearTrafficLight', 'eventMoment', 'ignoreWorkflows', 'networkTypes', 'onStatusesOnly', 'periodicity', 'triggerType', 'triggeredOnStatus',
      'triggeringRolesType', 'triggeringRoles', 'visibility', 'weekdays', 'targetTime', 'targetTimeUnit'];
    for (const k of Object.keys(r)) if (!KNOWN.includes(k) && !empty(r[k])) v.problem?.(`Το πεδίο «${k}» του ruleset δεν υποστηρίζεται στη μεταφορά`);
    r.rules = list(r.rules).map((x) => v.ref('rule', String(x)));
    r.statuses = list(r.statuses).map((x) => v.ref('status', String(x)));
    if (!empty(r.status_id)) r.status_id = [v.ref('status', String(r.status_id))].map((x) => (/^\d+$/.test(x) ? Number(x) : x))[0];
    if (!empty(r.workflow_ids)) r.workflow_ids = list(r.workflow_ids).map((x) => v.ref('workflow', String(x))).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
    return r;
  };

  /** Ό,τι βγαίνει έξω από το myClaim ή μοιάζει με κλειδί: θέλει έγκριση πριν γραφτεί. Ίδια τιμή = ίδιο id, μία έγκριση. */
  const OUTSIDE = /(https?|s?ftps?|wss?):\/\/|[\w.+-]+@[\w-]+\.\w|password|secret|api[-_ ]?key|functions-key|token|bearer|authorization/i;
  const externals = (rule: Json): External[] =>
    SIDES.flatMap((side) =>
      list(rule[side]).flatMap((a, index) => {
        const types = new Map<string, string>(list(a.params?.definitions).map((d) => [d?.key, d?.paramType]));
        return Object.entries(a.params?.values ?? {})
          .filter(([k, x]) => !empty(x) && typeof x !== 'boolean' && typeof x !== 'number' && (k === 'url' || types.get(k) === 'EMAIL_ADDRESS_FIELD' || OUTSIDE.test(typeof x === 'string' ? x : JSON.stringify(x))))
          .map(([param, value]) => ({
            id: JSON.stringify([a.automatedStrategy, param, canon(value)]),
            label: `${String(a.automatedStrategy).replace(/Strategy$/, '')} › ${param}`, value, side, index, strategy: a.automatedStrategy, param,
          }));
      }),
    );
  /** Βάζει τις τιμές που άλλαξε ο χρήστης στην έγκριση. */
  const withEdits = (rule: Json, edits: Map<string, any>): Json => {
    const r = clone(rule);
    for (const e of externals(rule)) if (edits.has(e.id)) r[e.side][e.index].params.values[e.param] = clone(edits.get(e.id));
    return r;
  };
  /** Επεξεργασία ως κείμενο: λίστα = μία τιμή ανά γραμμή, αντικείμενο = JSON. */
  const toText = (v: any): string => (typeof v === 'string' ? v : Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join('\n') : JSON.stringify(v, null, 1));
  const fromText = (text: string, original: any): any => {
    if (typeof original === 'string') return text;
    if (Array.isArray(original) && original.every((x) => typeof x === 'string')) return text.split('\n').map((x) => x.trim()).filter(Boolean);
    return JSON.parse(text);
  };

  /** Τι θα άλλαζε στο rule του προορισμού. Χωρίς id, uuid, ιδιοκτήτη και ενεργό: αυτά μένουν του προορισμού.
   *  nowShown / nextShown: τα ίδια με ονόματα αντί για ids, μόνο για την εμφάνιση· η σύγκριση γίνεται πάντα στα ids. */
  const diffRule = (now: Json, next: Json, nowShown = now, nextShown = next): Difference[] => {
    const out: Difference[] = [];
    const add = (label: string, a: any, b: any, sa = a, sb = b) => {
      if (!same(a, b)) out.push({ label, before: show(sa), after: show(sb) });
    };
    add('Συνθήκη', now.condition, next.condition, nowShown.condition, nextShown.condition);
    for (const side of SIDES) {
      const [a, b, sa, sb] = [now, next, nowShown, nextShown].map((r) => list(r[side]));
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const label = `${side === 'passed' ? 'PASS' : 'FAIL'} ${i + 1}`;
        if (!a[i] || !b[i] || a[i].automatedStrategy !== b[i].automatedStrategy) {
          const brief = (x: any) => x && { [x.automatedStrategy]: x.params?.values };
          add(label, brief(a[i]), brief(b[i]), brief(sa[i]), brief(sb[i]));
          continue;
        }
        const name = `${label} › ${String(a[i].automatedStrategy).replace(/Strategy$/, '')}`;
        const [va, vb] = [a[i].params?.values ?? {}, b[i].params?.values ?? {}];
        for (const k of new Set([...Object.keys(va), ...Object.keys(vb)])) add(`${name} › ${k}`, va[k], vb[k], sa[i].params?.values?.[k], sb[i].params?.values?.[k]);
        for (const k of new Set([...Object.keys(a[i]), ...Object.keys(b[i])])) if (k !== 'params') add(`${name} › ${k}`, a[i][k], b[i][k], sa[i][k], sb[i][k]);
      }
    }
    for (const k of ['title', 'description', 'conditionDescription', 'conditionPlaceholderUnit', 'categories', 'networkTypes', 'crossNetwork']) add(k, now[k], next[k]);
    return out;
  };
  const diffRuleset = (now: Json, next: Json, nowShown = now, nextShown = next): Difference[] => {
    const skip = ['id', 'uuid', 'owner_id', 'active'];
    // οι λίστες ids έρχονται άλλοτε ως αριθμοί και άλλοτε ως κείμενο· στα statuses δεν μετράει η σειρά
    const value = (r: Json, k: string) => (k === 'rules' || k === 'workflow_ids' ? list(r[k]).map(String) : k === 'statuses' ? list(r[k]).map(String).sort() : r[k]);
    const text = (r: Json, k: string) => (['rules', 'statuses', 'workflow_ids'].includes(k) ? value(r, k).join('\n') || '—' : show(r[k]));
    return [...new Set([...Object.keys(now), ...Object.keys(next)])].filter((k) => !skip.includes(k) && !same(value(now, k), value(next, k)))
      .map((k) => ({ label: k, before: text(nowShown, k), after: text(nextShown, k) }));
  };

  /** Τα σώματα του SaveRule / SaveRuleSet, όπως τα στέλνει η φόρμα του myClaim. now = η εγγραφή που ενημερώνεται. */
  const rulePayload = (next: Json, now: Json | null, uuid: string): Json => ({
    title: null, description: null, conditionDescription: null, conditionPlaceholderUnit: null, ...next,
    condition: { groups: [], filter: [], ...next.condition }, passed: list(next.passed), failed: list(next.failed),
    ...(now ? { id: now.id, uuid: now.uuid, owner_id: now.owner_id, active: now.active } : { id: undefined, uuid, owner_id: null, active: false }),
  });
  const rulesetPayload = (next: Json, now: Json | null, uuid: string): Json => ({
    triggeringRoles: null, actionButtonName: null, billingType: null, workflow_ids: null, weekdays: null, processFeature: null, ...next,
    rules: list(next.rules).map(Number), statuses: list(next.statuses).map(String), events: list(next.events),
    ...(now ? { id: now.id, uuid: now.uuid, owner_id: now.owner_id, active: now.active } : { id: undefined, uuid, owner_id: null, active: false }),
  });

  /** Σειρά εγγραφής: πρώτα όσα καλούνται με «Apply Rule». Όσα καλούν κυκλικά το ένα το άλλο γυρνούν χωριστά. */
  const order = (ids: string[], needs: (id: string) => string[]) => {
    const done: string[] = [];
    let rest = ids;
    while (rest.length) {
      const ready = rest.filter((id) => needs(id).every((n) => !rest.includes(n)));
      if (!ready.length) break;
      done.push(...ready);
      rest = rest.filter((id) => !ready.includes(id));
    }
    return { sorted: done, cycle: rest };
  };

  return { clone, list, empty, norm, same, visitRule, visitRuleset, externals, withEdits, toText, fromText, diffRule, diffRuleset, rulePayload, rulesetPayload, order };
}

async function transferRules(core: ReturnType<typeof transferCore>) {
  const w = window as any;
  if (location.hostname !== 'gold.dat.de' || !location.pathname.startsWith('/myClaim/')) {
    alert('Η μεταφορά γράφει μόνο στο δοκιμαστικό. Άνοιξε τη «Διαχείριση κανόνων» στο gold.dat.de και ξαναπάτησε τον σελιδοδείκτη.');
    return;
  }
  const ajax = w.jQuery?.ajax;
  if (!ajax) return alert('Η μεταφορά δεν δουλεύει σε αυτή τη σελίδα (δεν βρέθηκε το jQuery).');
  if (document.getElementById('dev-portal-transfer')) return; // ανοιχτό ήδη

  const { norm, list } = core;
  const call = (url: string, body?: unknown): Promise<any> =>
    new Promise((resolve, reject) =>
      ajax({
        url, method: body ? 'POST' : 'GET', data: body ? JSON.stringify(body) : undefined, contentType: 'application/json', dataType: 'json', cache: false, timeout: 60000,
        success: resolve,
        error: (x: { status: number }, kind: string) => reject(new Error(x.status && x.status !== 200 ? `HTTP ${x.status}` : kind)),
      }),
    );
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const pause = () => new Promise((r) => setTimeout(r, 120)); // με ανάσα, για να μη φορτώνουμε το myClaim

  // ---------- παράθυρο (shadow DOM: δεν μπλέκει με τα στυλ της σελίδας· μόνο textContent, ποτέ HTML από το αρχείο) ----------
  const host = document.createElement('div');
  host.id = 'dev-portal-transfer';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
  const root = host.attachShadow({ mode: 'open' });
  for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, (e) => e.stopPropagation());
  type Child = Node | string | null | false | undefined;
  const h = (tag: string, props: Json = {}, ...children: Child[]): any => {
    const el = document.createElement(tag);
    Object.assign(el, props);
    for (const c of children) if (c) el.append(c);
    return el;
  };
  // το replaceChildren γράφει το false ως κείμενο: κρατάμε μόνο ό,τι υπάρχει
  const put = (el: HTMLElement, ...children: Child[]) => el.replaceChildren(...children.filter((c): c is Node | string => !!c));
  const style = h('style', {
    textContent: `*{box-sizing:border-box}.back{position:absolute;inset:0;background:rgba(0,0,0,.45);display:flex;justify-content:center;padding:24px}
.box{background:#fff;color:#1c1c1e;font:14px/1.45 system-ui,sans-serif;border-radius:12px;width:min(1000px,100%);display:flex;flex-direction:column;overflow:hidden}
header,footer{padding:12px 20px;border-bottom:1px solid #ddd;display:flex;gap:12px;align-items:center;justify-content:space-between}footer{border:0;border-top:1px solid #ddd;flex-wrap:wrap}
main{padding:8px 20px 20px;overflow:auto;flex:1}h2{font-size:17px;margin:0}h3{font-size:15px;margin:20px 0 6px}.item{padding:8px 0;border-bottom:1px solid #eee}.item label{display:flex;gap:8px;align-items:baseline}
.tag{font-size:12px;padding:1px 8px;border-radius:9px;background:#eee;white-space:nowrap}.new{background:#d9f2df}.diff{background:#ffe9c7}.bad,.err{color:#a40000}.hint{color:#5a5a5f;font-size:13px}.ok{color:#176b2c}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:2px 0;padding:6px;background:#f5f5f7;max-height:180px;overflow:auto;font:12px/1.4 ui-monospace,monospace}pre.before{background:#fdecec}pre.after{background:#eaf7ed}
textarea{width:100%;min-height:54px;font:12px/1.4 ui-monospace,monospace;padding:6px}input[type=text],select{font:inherit;padding:5px 8px;max-width:100%}button{font:inherit;padding:7px 14px;border-radius:8px;border:1px solid #bbb;background:#fff;cursor:pointer}
button.primary{background:#0a5fd0;color:#fff;border-color:#0a5fd0}button:disabled{opacity:.45;cursor:default}details{margin-left:24px}summary{cursor:pointer}ul{margin:4px 0;padding-left:20px}.map{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;align-items:center}`,
  });
  const main = h('main');
  const footer = h('footer');
  const close = h('button', { textContent: 'Κλείσιμο', onclick: () => host.remove() });
  root.append(style, h('div', { className: 'back' }, h('div', { className: 'box', role: 'dialog', ariaLabel: 'Μεταφορά στο gold' }, h('header', {}, h('h2', { textContent: 'Μεταφορά rules: παραγωγή → gold' }), close), main, footer)));
  document.body.append(host);
  const status = (text: string, bad = false) => main.replaceChildren(h('p', { className: bad ? 'err' : 'hint', textContent: text }));

  // ---------- 1. αρχείο ----------
  const src: Json | null = await new Promise((resolve) => {
    const error = h('p', { className: 'err' });
    const input = h('input', { type: 'file', accept: '.json,application/json' });
    input.onchange = async () => {
      try {
        const f = JSON.parse((await input.files[0].text()).replace(/^\uFEFF/, ''));
        if (f?.format !== 'devportal-myclaim-rules' || !Array.isArray(f.rules) || !Array.isArray(f.rulesets)) throw new Error('Δεν είναι αρχείο εξαγωγής του Dev Portal.');
        if (f.host !== 'www.dat.de') throw new Error(f.host ? `Το αρχείο είναι από το ${f.host}. Χρειάζεται εξαγωγή από την παραγωγή (www.dat.de).` : 'Το αρχείο είναι από παλιό σελιδοδείκτη. Κάνε νέα εξαγωγή από την παραγωγή.');
        resolve(f);
      } catch (e) {
        error.textContent = message(e);
      }
    };
    main.replaceChildren(h('p', { textContent: 'Διάλεξε το αρχείο που κατέβασε η «Εξαγωγή από myClaim» στην παραγωγή. Μέχρι να πατήσεις «Μεταφορά», δεν γράφεται τίποτα.' }), input, error);
  });
  if (!src) return;
  // κάθε πελάτης έχει το δίκτυό του (π.χ. DATHELLAS, GROUPAMA): οι λίστες του gold διαβάζονται για όσα έχει το αρχείο
  const networks = [...new Set<string>([...src.rules, ...src.rulesets].flatMap((r: Json) => list(r.networkTypes)).map(String))];
  if (!networks.length) networks.push('DATHELLAS');
  const perNetwork = async (read: (network: string) => Promise<Row[]>) => {
    const found = new Map<string, Row>();
    for (const n of networks) for (const r of await read(n)) found.set(r.id, r);
    return [...found.values()];
  };

  // ---------- 2. τι υπάρχει στο gold ----------
  interface Row { id: string; name: string; owner?: string; uuid?: string }
  const row = (x: any): Row => ({ id: String(x.id), name: String(x.name ?? ''), owner: x.owner_id ? String(x.owner_id) : undefined, uuid: x.uuid ?? undefined });
  /** ενεργά και ανενεργά, με τα ίδια φίλτρα που στέλνει η σελίδα: ένα όνομα που δεν φάνηκε θα γραφόταν δεύτερη φορά */
  const all = async (kind: 'Rule' | 'RuleSet'): Promise<Row[]> => [...(await page(kind, true)), ...(await page(kind, false))];
  const page = async (kind: 'Rule' | 'RuleSet', active: boolean): Promise<Row[]> => {
    const columns = kind === 'Rule' ? ['name', 'categories', 'networkTypes', 'active'] : ['name', 'countRules', 'category', 'networkTypes', 'ignoreWorkflows', 'active'];
    const out: Row[] = [];
    for (;;) {
      const data = (await call(`/myClaim/json/rules/List${kind}s?count=50&offset=${out.length}&sortColumns[]=name&${columns.map((c) => `searchIn[]=${c}`).join('&')}&initialLoad=true&recount=true`, { filter: { active: { value: [{ label: active ? 'Ναι' : 'Όχι', value: String(active) }], label: 'Ενεργό', filterType: 'BooleanFilterElement' } } }))?.data;
      if (typeof data?.total !== 'number' || !Array.isArray(data.list)) throw new Error('άγνωστη απάντηση από τη λίστα');
      out.push(...data.list.map(row));
      if (out.length >= data.total) return out;
      if (!data.list.length || out.length > 2000) throw new Error('η λίστα σταμάτησε πριν το τέλος');
    }
  };
  const getRule = async (id: string): Promise<Json> => {
    const r = (await call(`/myClaim/json/rules/GetRule?ruleId=${encodeURIComponent(id)}`))?.data?.rule;
    if (String(r?.id) !== id) throw new Error(`δεν διαβάστηκε το rule ${id}`);
    return r;
  };
  const getRuleset = async (id: string): Promise<Json> => {
    const r = (await call(`/myClaim/json/rules/GetRuleSet?ruleSetId=${encodeURIComponent(id)}`))?.data;
    if (String(r?.id) !== id) throw new Error(`δεν διαβάστηκε το ruleset ${id}`);
    return r;
  };
  const FIELDS = '/myClaim/json/helper/ConditionFields?conditionFieldsType=SQL_PROVIDER';

  /** λίστες του gold ανά είδος id· null = δεν διαβάστηκε */
  const target = new Map<string, Row[]>();
  let rules: Row[] = [];
  let rulesets: Row[] = [];
  let me: string | undefined; // ο ιδιοκτήτης (owner_id) του λογαριασμού στο gold
  let known = new Set<string>(); // ό,τι υπήρχε όταν έγινε η σύγκριση: 'Rule:1' | 'RuleSet:2'
  let account: { name: string; customerNumber: string } | null = null;
  const nowRules = new Map<string, Json>(); // id στην παραγωγή -> το rule με το ίδιο όνομα στο gold
  const nowRulesets = new Map<string, Json>();
  const templateFields = new Map<string, Set<string> | null>();
  const lists: Record<string, Record<string, string>> = {}; // τιμές πεδίων συνθηκών στην παραγωγή
  for (const [group, prefix] of [['entities', ''], ['groups', '#']] as const) {
    for (const [k, d] of Object.entries<any>(src.conditionFields?.[group] ?? {})) {
      for (const [f, x] of Object.entries<any>(d?.fields ?? {})) if (x?.list) lists[`${prefix}${k}.${f}`] = x.list;
    }
  }
  const srcRules = new Map<string, Json>(src.rules.map((r: Json) => [String(r.id), r]));
  const srcRulesets = new Map<string, Json>(src.rulesets.map((r: Json) => [String(r.id), r]));
  const twins = (rows: Row[], name: string) => rows.filter((r) => norm(r.name) === norm(name));

  /** Κάθε id που χρησιμοποιεί ένα rule / ruleset, ανά είδος */
  const refsOf = (item: Json, kind: 'rule' | 'ruleset') => {
    const out: [string, string][] = [];
    const v: Visitor = { ref: (k, id) => (out.push([k, id]), id) };
    if (kind === 'rule') core.visitRule(item, lists, v);
    else core.visitRuleset(item, v);
    return out;
  };

  const readTarget = async () => {
    status('Διαβάζω τι υπάρχει στο gold…');
    const people = new Map<string, Json>(); // owner_id -> {name, customerNumber}
    target.set('status', await perNetwork(async (n) => {
      const st = (await call(`/myClaim/json/statuses/ListStatuses?activeOnly=false&builtInOnly=false&operation=receive&networkType=${encodeURIComponent(n)}`))?.data;
      if (!Array.isArray(st?.statuses)) throw new Error(`δεν διαβάστηκαν τα statuses (${n})`);
      for (const [id, o] of Object.entries<any>(st.owners ?? {})) people.set(id, o);
      return st.statuses.map(row);
    }));
    target.set('template', await perNetwork(async (n) => {
      const templates = await call(`/myClaim/restApi/v1/templates?accessType=write&networkType=${encodeURIComponent(n)}&embedded=owner`);
      if (!Array.isArray(templates)) throw new Error(`δεν διαβάστηκαν τα πρότυπα (${n})`);
      for (const t of templates) if (t.owner?.customerNumber && !people.has(String(t.owner_id))) people.set(String(t.owner_id), t.owner);
      return templates.map(row);
    }));
    [rules, rulesets] = [await all('Rule'), await all('RuleSet')];
    known = new Set([...rules.map((r) => `Rule:${r.id}`), ...rulesets.map((r) => `RuleSet:${r.id}`)]);
    // ο λογαριασμός: ο ιδιοκτήτης των περισσότερων rules / rulesets· αν δεν υπάρχουν, των προτύπων
    const ownersOf = (rows: Row[]) => rows.map((r) => r.owner).filter((x): x is string => !!x);
    const owners = ownersOf([...rules, ...rulesets]).length ? ownersOf([...rules, ...rulesets]) : ownersOf(target.get('template')!);
    me = [...new Set(owners)].sort((a, b) => owners.filter((o) => o === b).length - owners.filter((o) => o === a).length)[0];
    const info = me ? people.get(me) : undefined;
    account = info?.customerNumber ? { name: String(info.name), customerNumber: String(info.customerNumber) } : null;
    // ό,τι ανήκει σε άλλον δεν ενημερώνεται ποτέ (στα rulesets η λίστα δεν λέει ιδιοκτήτη)
    if (me) [rules, rulesets] = [rules, rulesets].map((l) => l.filter((r) => !r.owner || r.owner === me));

    const used = [...src.rules.flatMap((r: Json) => refsOf(r, 'rule')), ...src.rulesets.flatMap((r: Json) => refsOf(r, 'ruleset'))] as [string, string][];
    const kinds = new Set(used.map(([k]) => k));
    const optional = async (kind: string, read: () => Promise<Row[]>) => {
      try {
        target.set(kind, await read());
      } catch {
        target.set(kind, []); // χωρίς λίστα δεν γίνεται αντιστοίχιση: φαίνεται στα «εκκρεμεί»
      }
      await pause();
    };
    if (kinds.has('email')) await optional('email', () => perNetwork(async (n) => (await call(`/myClaim/restApi/v1/configResources/EMAIL_TEMPLATE?networkTypes=${encodeURIComponent(n)}`)).map(row)));
    if (kinds.has('workflow')) {
      // το 100 είναι το κοινό workflow «Προεπιλογή» του myClaim, ίδιο παντού· τα άλλα φαίνονται μόνο στη σελίδα ενός status
      const shown = [...document.querySelectorAll<HTMLOptionElement>('#status-workflowSelector option')].map((o) => ({ id: o.value, name: (o.textContent ?? '').trim() })).filter((o) => /^[1-9]\d*$/.test(o.id) && o.name);
      target.set('workflow', shown.some((o) => o.id === '100') ? shown : [{ id: '100', name: 'Προεπιλογή' }, ...shown]);
    }
    for (const kind of kinds) {
      if (!kind.startsWith('option:')) continue;
      const key = kind.slice(7);
      await optional(kind, () => perNetwork(async (n) => list((await call(`/myClaim/json/core/GetListSourceOptions?sourceName=${encodeURIComponent(key)}`, { networkType: n }))?.data).map((o) => ({ id: String(o.value), name: String(o.label) }))));
    }
    if ([...kinds].some((k) => k.startsWith('field:'))) {
      const data = (await call(FIELDS))?.data;
      for (const kind of kinds) {
        if (!kind.startsWith('field:')) continue;
        const [, group, entity, field] = /^field:(#?)(.*)\.([^.]+)$/.exec(kind)!;
        target.set(kind, Object.entries(data?.[group ? 'groups' : 'entities']?.[entity]?.fields?.[field]?.list ?? {}).map(([id, name]) => ({ id, name: String(name) })));
      }
    }
    nowRules.clear();
    nowRulesets.clear();
    for (const [items, rows, now, get] of [[srcRules, rules, nowRules, getRule], [srcRulesets, rulesets, nowRulesets, getRuleset]] as const) {
      for (const [id, r] of items) {
        const found = twins(rows, r.name);
        if (found.length !== 1) continue;
        status(`Διαβάζω από το gold: ${r.name}`);
        now.set(id, await get(found[0].id));
        await pause();
      }
    }
  };

  // ---------- 3. αντιστοίχιση και σύγκριση ----------
  const chosen = new Map<string, string>(); // 'status:123' -> id στο gold, όπως το διάλεξε ο χρήστης
  const edits = new Map<string, any>();
  const approved = new Set<string>();
  const pick = new Set<string>(); // 'rule:1' | 'ruleset:2'
  const created = new Map<string, string>(); // rule της παραγωγής -> νέο id στο gold
  const statusUuid = new Map<string, string>(list(src.statusDetails).filter((s) => s?.uuid).map((s) => [String(s.id), String(s.uuid)]));
  const KIND: Record<string, string> = { status: 'Status', template: 'Πρότυπο', email: 'Πρότυπο email', workflow: 'Workflow', rule: 'Rule' };
  const kindLabel = (k: string) => KIND[k] ?? k.replace(/^(option|field):#?/, '');
  const sourceName = (kind: string, id: string): string | null => {
    const by = (l: any) => list(l).find((x) => String(x?.id) === id)?.name;
    const name =
      kind === 'rule' ? srcRules.get(id)?.name
        : kind === 'status' ? (by(src.statuses) ?? by(src.statusDetails))
          : kind === 'template' ? src.conditionFields?.entities?.[`FieldSet.${id}`]?.title
            : kind === 'workflow' ? by(src.workflows)
              : kind === 'email' ? src.listOptions?.emailTemplateId?.[id]
                : kind.startsWith('option:') ? src.listOptions?.[kind.slice(7)]?.[id]
                  : lists[kind.slice(6)]?.[id];
    return name ? String(name) : null;
  };
  const resolve = (kind: string, id: string): string | null => {
    const mine = chosen.get(`${kind}:${id}`);
    if (mine) return mine;
    const rows = target.get(kind) ?? [];
    const uuid = kind === 'status' ? statusUuid.get(id) : undefined;
    const byUuid = uuid && rows.find((r) => r.uuid === uuid);
    if (byUuid) return byUuid.id;
    const name = sourceName(kind, id);
    const found = name ? rows.filter((r) => norm(r.name) === norm(name)) : [];
    const own = found.filter((r) => r.owner && r.owner === me); // ίδιο όνομα και σε άλλον πελάτη: μετράει το δικό του
    return found.length === 1 ? found[0].id : own.length === 1 ? own[0].id : null;
  };
  /** Όνομα εγγραφής του gold για την οθόνη, π.χ. «Vehicle Selected (121656)» */
  const goldName = (kind: string, id: string) => {
    const name = (kind === 'rule' ? rules : (target.get(kind) ?? [])).find((r) => r.id === id)?.name;
    return name ? `${name} (${id})` : id;
  };
  const goldShown = (item: Json, kind: 'rule' | 'ruleset') => (kind === 'rule' ? core.visitRule(item, lists, { ref: goldName }) : core.visitRuleset(item, { ref: goldName }));
  /** Το περιεχόμενο όπως θα γραφτεί στο gold και τι το εμποδίζει. Νέο rule που δεν έχει γραφτεί ακόμα: «νέο: όνομα». */
  const build = (item: Json, kind: 'rule' | 'ruleset') => {
    const problems = new Set<string>();
    const v: Visitor = {
      problem: (t) => problems.add(t),
      ref: (k, id) => {
        if (k !== 'rule') {
          const to = resolve(k, id);
          if (!to) problems.add(`${kindLabel(k)} «${sourceName(k, id) ?? `#${id}`}»: διάλεξε το αντίστοιχο στο gold${k === 'workflow' ? ' (αν δεν είναι στη λίστα, άνοιξε πρώτα τη σελίδα ενός status στο gold και ξαναπάτησε τον σελιδοδείκτη)' : ''}`);
          return to ?? `?${id}`;
        }
        const r = srcRules.get(id);
        const now = created.get(id) ?? nowRules.get(id)?.id;
        if (now) return String(now);
        if (!r) problems.add(`Καλεί το rule #${id}, που δεν είναι στο αρχείο`);
        else if (twins(rules, r.name).length > 1) problems.add(`Υπάρχουν πολλά rules με όνομα «${r.name}» στο gold`);
        else if (!pick.has(`rule:${id}`)) problems.add(`Χρειάζεται και το rule «${r.name}»`);
        return `νέο: ${r?.name ?? id}`;
      },
      field: (t, f) => {
        const to = resolve('template', t);
        const fields = to ? templateFields.get(to) : undefined;
        if (to && fields === null) problems.add('Δεν διαβάστηκαν τα πεδία του προτύπου από το gold');
        else if (fields && !fields.has(f)) problems.add(`Λείπει το πεδίο «${f}» από το πρότυπο του gold`);
      },
    };
    const name = item.name;
    if (twins(kind === 'rule' ? rules : rulesets, name).length > 1) problems.add(`Υπάρχουν πολλά με όνομα «${name}» στο gold`);
    const visit = (by: Visitor) => (kind === 'rule' ? core.visitRule(core.withEdits(item, edits), lists, by) : core.visitRuleset(item, by));
    const next = visit(v);
    const shown = visit({ ref: (k, id) => {
      const to = v.ref(k, id);
      return to.startsWith('?') ? `${sourceName(k, id) ?? `#${id}`} (δεν βρέθηκε στο gold)` : goldName(k, to);
    } });
    return { next, shown, problems: [...problems] };
  };
  /** Τα πεδία των προτύπων που αντιστοιχίστηκαν, για να φανεί αν λείπει κάποιο που χρησιμοποιεί μια συνθήκη */
  const loadTemplates = async () => {
    const wanted = new Set<string>();
    for (const r of srcRules.values()) core.visitRule(r, lists, { ref: (_k, id) => id, field: (t) => { const to = resolve('template', t); if (to) wanted.add(to); } });
    for (const id of wanted) {
      if (templateFields.has(id)) continue;
      try {
        const e = (await call(`${FIELDS}&templateId=${encodeURIComponent(id)}`))?.data?.entities?.[`FieldSet.${id}`];
        templateFields.set(id, e?.fields ? new Set(Object.keys(e.fields)) : null);
      } catch {
        templateFields.set(id, null);
      }
      await pause();
    }
  };

  // ---------- 4. οθόνη ----------
  let user = '';
  let note = `Μεταφορά από παραγωγή (${String(src.exportedAt ?? '').slice(0, 10)})`;
  const open = new Set<string>();
  const details = (key: string, title: string, ...children: Child[]) => {
    const d = h('details', { open: open.has(key) }, h('summary', { textContent: title }), ...children);
    d.ontoggle = () => (d.open ? open.add(key) : open.delete(key));
    return d;
  };
  /** Επιλογή ruleset ή rule: μαζί και τα νέα rules που χρειάζεται */
  const select = (key: string, on: boolean) => {
    if (!on) return pick.delete(key);
    pick.add(key);
    const [kind, id] = key.split(':') as ['rule' | 'ruleset', string];
    const item = (kind === 'rule' ? srcRules : srcRulesets).get(id)!;
    for (const [k, r] of refsOf(item, kind)) if (k === 'rule' && srcRules.has(r) && !nowRules.has(r) && !pick.has(`rule:${r}`)) select(`rule:${r}`, true);
  };
  const picked = (kind: 'rule' | 'ruleset') => [...pick].filter((k) => k.startsWith(`${kind}:`)).map((k) => k.slice(kind.length + 1));
  const needs = (id: string) => refsOf(srcRules.get(id)!, 'rule').filter(([k]) => k === 'rule').map(([, r]) => r);

  const render = () => {
    const scroll = main.scrollTop;
    const blockers: string[] = [];
    const section = (kind: 'rule' | 'ruleset') => {
      const now = kind === 'rule' ? nowRules : nowRulesets;
      const rows = [...(kind === 'rule' ? srcRules : srcRulesets)].map(([id, item]) => {
        const key = `${kind}:${id}`;
        const old = now.get(id);
        const { next, shown, problems } = build(item, kind);
        const changes = old ? (kind === 'rule' ? core.diffRule : core.diffRuleset)(old, next, goldShown(old, kind), shown) : [];
        const isSame = !!old && !problems.length && !changes.length;
        if (isSame) pick.delete(key);
        const on = pick.has(key);
        if (on) problems.forEach((p) => blockers.push(`${item.name}: ${p}`));
        const inactive = item.active === false || item.active === 'false';
        return h('div', { className: 'item' },
          h('label', {},
            h('input', { type: 'checkbox', checked: on, disabled: isSame, onchange: (e: any) => { select(key, e.target.checked); render(); } }),
            h('span', { textContent: item.name }),
            h('span', { className: `tag ${old ? (isSame ? '' : 'diff') : 'new'}`, textContent: old ? (isSame ? 'ίδιο' : 'υπάρχει με διαφορές') : 'νέο' }),
            inactive && h('span', { className: 'tag', textContent: 'ανενεργό στην παραγωγή' }),
            !!old && !isSame && h('span', { className: 'hint', textContent: on ? 'Θα ενημερωθεί' : 'Μένει όπως είναι· τσέκαρέ το για ενημέρωση' })),
          !!problems.length && (on || !!old) && h('ul', { className: 'bad' }, ...problems.map((p) => h('li', { textContent: p }))),
          !!changes.length && details(key, `Διαφορές (${changes.length})`, ...changes.map((c) => h('div', {},
            h('strong', { textContent: c.label }), h('div', { className: 'hint', textContent: 'Τώρα στο gold' }), h('pre', { className: 'before', textContent: c.before }),
            h('div', { className: 'hint', textContent: 'Μετά την ενημέρωση' }), h('pre', { className: 'after', textContent: c.after })))));
      });
      return [h('h3', { textContent: kind === 'rule' ? `Rules (${srcRules.size})` : `Rulesets (${srcRulesets.size})` }), ...rows];
    };
    const sets = section('ruleset');
    const singles = section('rule');

    // αντιστοιχίσεις: όσες αφορούν επιλεγμένα ή όσα συγκρίνονται
    const refs = new Map<string, [string, string]>();
    for (const [kind, items, now] of [['rule', srcRules, nowRules], ['ruleset', srcRulesets, nowRulesets]] as const) {
      for (const [id, item] of items) if (pick.has(`${kind}:${id}`) || now.has(id)) for (const [k, r] of refsOf(item, kind)) if (k !== 'rule') refs.set(`${k}:${r}`, [k, r]);
    }
    const mapping = [...refs].sort((a, b) => Number(!!resolve(...a[1])) - Number(!!resolve(...b[1])) || a[0].localeCompare(b[0])).flatMap(([key, [k, id]]) => {
      const to = resolve(k, id);
      const label = `${kindLabel(k)}: ${sourceName(k, id) ?? `#${id} (χωρίς όνομα στο αρχείο)`}`;
      return [
        h('span', { className: to ? '' : 'bad', textContent: label }),
        h('select', { ariaLabel: label, onchange: async (e: any) => {
          if (e.target.value) chosen.set(key, e.target.value);
          else chosen.delete(key);
          if (k === 'template') await loadTemplates();
          render();
        } }, h('option', { value: '', textContent: '— διάλεξε —' }), ...(target.get(k) ?? []).map((r) => h('option', { value: r.id, textContent: `${r.name} (${r.id})`, selected: r.id === to }))),
      ];
    });

    // εγκρίσεις: ό,τι βγαίνει έξω, για τα επιλεγμένα rules
    const outside = new Map<string, { e: External; rules: string[]; gold: Map<string, any> }>();
    for (const id of picked('rule')) {
      const item = srcRules.get(id)!;
      for (const e of core.externals(item)) {
        const g = outside.get(e.id) ?? outside.set(e.id, { e, rules: [], gold: new Map() }).get(e.id)!;
        if (!g.rules.includes(item.name)) g.rules.push(item.name);
        const a = nowRules.get(id)?.[e.side]?.[e.index];
        const x = a?.automatedStrategy === e.strategy ? a.params?.values?.[e.param] : undefined;
        if (!core.empty(x) && !core.same(x, e.value)) g.gold.set(core.toText(x), x);
      }
    }
    const approvals = [...outside.values()].map(({ e, rules: names, gold }) => {
      const value = edits.has(e.id) ? edits.get(e.id) : e.value;
      const set = (x: any) => { if (core.same(x, e.value)) edits.delete(e.id); else edits.set(e.id, x); approved.delete(e.id); render(); };
      if (!approved.has(e.id)) blockers.push(`Έγκριση: ${e.label} (${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ''})`);
      return h('div', { className: 'item' },
        h('strong', { textContent: e.label }), h('div', { className: 'hint', textContent: names.join(', ') }),
        h('textarea', { ariaLabel: `${e.label}: ${names[0]}`, spellcheck: false, value: core.toText(value), onchange: (ev: any) => {
          try {
            set(core.fromText(ev.target.value, e.value));
          } catch {
            alert('Δεν είναι έγκυρο JSON. Η αλλαγή δεν κρατήθηκε.');
            render();
          }
        } }),
        ...[...gold].map(([text, x]) => h('button', { textContent: `Κράτα του gold: ${text.slice(0, 60)}`, onclick: () => set(x) })),
        edits.has(e.id) && h('button', { textContent: 'Επαναφορά της παραγωγής', onclick: () => set(e.value) }),
        h('label', {}, h('input', { type: 'checkbox', checked: approved.has(e.id), onchange: (ev: any) => { if (ev.target.checked) approved.add(e.id); else approved.delete(e.id); render(); } }), h('span', { textContent: 'Εγκρίνω αυτή την τιμή για το gold' })));
    });

    const cycle = core.order(picked('rule').filter((id) => !nowRules.has(id)), needs).cycle;
    if (cycle.length) blockers.push(`Καλούν κυκλικά το ένα το άλλο: ${cycle.map((id) => srcRules.get(id)!.name).join(', ')}`);
    const other = !account ? 'Δεν επιβεβαιώθηκε ο πελάτης του λογαριασμού στο gold: έλεγξέ τον πριν συνεχίσεις.'
      : account.customerNumber !== String(src.customerNumber) ? `Άλλος πελάτης: το αρχείο είναι του ${src.customerNumber}, ο λογαριασμός στο gold είναι ${account.customerNumber}.` : '';

    put(main,
      h('p', { textContent: `Αρχείο: πελάτης ${src.customerNumber}, ${String(src.exportedAt ?? '').slice(0, 16).replace('T', ' ')} · Λογαριασμός στο gold: ${account ? `${account.name} (${account.customerNumber})` : 'άγνωστος'}` }),
      other && h('p', { className: 'err', textContent: other }),
      !!list(src.warnings).length && h('p', { className: 'err', textContent: `Η εξαγωγή δεν ήταν πλήρης: ${list(src.warnings).join(' · ')}` }),
      h('p', { className: 'hint', textContent: 'Διάλεξε rulesets· τα νέα rules που χρειάζονται μπαίνουν μαζί. Τα νέα rulesets δημιουργούνται ανενεργά. Ονόματα πεδίων και αριθμοί μέσα σε κώδικα (JavaScript) δεν ελέγχονται.' }),
      ...sets, ...singles,
      !!mapping.length && h('h3', { textContent: 'Αντιστοιχίσεις' }), !!mapping.length && h('div', { className: 'map' }, ...mapping),
      !!approvals.length && h('h3', { textContent: `URLs, κλειδιά και παραλήπτες (${approvals.length})` }),
      !!approvals.length && h('p', { className: 'hint', textContent: 'Αν μείνουν οι τιμές της παραγωγής, το gold θα καλεί πραγματικά συστήματα και θα στέλνει πραγματικά email.' }),
      ...approvals,
    );
    main.scrollTop = scroll;

    const total = pick.size;
    const go = h('button', { className: 'primary', textContent: `Μεταφορά (${total})`, disabled: !total || !!blockers.length || !user.trim() || !note.trim(), onclick: () => apply(other) });
    const ready = () => { go.disabled = !total || !!blockers.length || !user.trim() || !note.trim(); };
    put(footer,
      h('div', {},
        h('input', { type: 'text', placeholder: 'Όνομα χρήστη', ariaLabel: 'Όνομα χρήστη', value: user, oninput: (e: any) => { user = e.target.value; ready(); } }), ' ',
        h('input', { type: 'text', placeholder: 'Μήνυμα έκδοσης', ariaLabel: 'Μήνυμα έκδοσης', value: note, size: 36, oninput: (e: any) => { note = e.target.value; ready(); } })),
      go,
      !!blockers.length && details('blockers', `Εκκρεμούν ${blockers.length}`, h('ul', { className: 'bad' }, ...[...new Set(blockers)].slice(0, 60).map((b) => h('li', { textContent: b })))),
    );
  };

  // ---------- 5. εγγραφή ----------
  const newUuid = () => crypto.randomUUID().toUpperCase();
  const apply = async (other: string) => {
    const ruleIds = [...core.order(picked('rule').filter((id) => !nowRules.has(id)), needs).sorted, ...picked('rule').filter((id) => nowRules.has(id))];
    const setIds = picked('ruleset');
    const updates = ruleIds.filter((id) => nowRules.has(id)).length + setIds.filter((id) => nowRulesets.has(id)).length;
    const text = `Στο gold θα δημιουργηθούν ${ruleIds.length + setIds.length - updates} και θα ενημερωθούν ${updates}.${updates ? '\nΟι ενημερώσεις ισχύουν αμέσως όπου χρησιμοποιούνται.' : ''}${other ? `\n\nΠΡΟΣΟΧΗ: ${other}` : ''}\n\nΝα συνεχίσω;`;
    if (!confirm(text)) return;
    close.disabled = true;
    footer.replaceChildren();
    const log = h('ul');
    const line = (t: string, className = '') => log.append(h('li', { textContent: t, className }));
    main.replaceChildren(h('h3', { textContent: 'Μεταφορά…' }), log);
    let current = '';
    try {
      const fresh = { rule: await all('Rule'), ruleset: await all('RuleSet') };
      for (const [kind, id] of [...ruleIds.map((x) => ['rule', x] as const), ...setIds.map((x) => ['ruleset', x] as const)]) {
        const isRule = kind === 'rule';
        const item = (isRule ? srcRules : srcRulesets).get(id)!;
        current = item.name;
        const seen = (isRule ? nowRules : nowRulesets).get(id) ?? null;
        const get = isRule ? getRule : getRuleset;
        const diff = isRule ? core.diffRule : core.diffRuleset;
        const now = seen ? await get(String(seen.id)) : null;
        // άλλαξε κάτι από τότε που το είδες; τότε δεν γράφουμε από πάνω
        if (now && (diff(seen!, now).length || now.name !== seen!.name)) throw new Error('άλλαξε στο gold στο μεταξύ');
        if (!now && fresh[kind].some((r) => norm(r.name) === norm(item.name) && !known.has(`${isRule ? 'Rule' : 'RuleSet'}:${r.id}`))) throw new Error('δημιουργήθηκε στο gold στο μεταξύ');
        const { next, problems } = build(item, kind);
        if (problems.length) throw new Error(problems.join(' · '));
        const objectToSave = (isRule ? core.rulePayload : core.rulesetPayload)(next, now, newUuid());
        const answer = await call(`/myClaim/json/rules/${isRule ? 'SaveRule' : 'SaveRuleSet'}`, { objectToSave, commitMessage: note.trim(), subUsername: user.trim() });
        const newId = String(answer?.data?.id ?? '');
        if (!/^\d+$/.test(newId) || (now && newId !== String(now.id))) throw new Error(`το myClaim δεν το αποθήκευσε (${JSON.stringify(answer?.events ?? answer ?? null).slice(0, 300)})`);
        if (isRule) created.set(id, newId);
        line(`${now ? 'Ενημερώθηκε' : 'Δημιουργήθηκε'}: ${item.name} (${newId})`, 'ok');
        // ξαναδιαβάζουμε: γράφτηκε ό,τι στείλαμε;
        const saved = await get(newId);
        const wrong = diff(saved, next);
        if (wrong.length) line(`${item.name}: το myClaim κράτησε αλλιώς: ${wrong.map((x) => x.label).join(', ')}. Έλεγξέ το.`, 'bad');
        if (!isRule && !now && saved.active !== false) {
          await call(`/myClaim/json/rules/SetActive?active=false&ruleSet=${encodeURIComponent(newId)}`);
          if ((await get(newId)).active !== false) line(`${item.name}: έμεινε ΕΝΕΡΓΟ. Απενεργοποίησέ το.`, 'bad');
        }
        await pause();
      }
      line('Τέλος. Τα νέα rulesets είναι ανενεργά: έλεγξέ τα και ενεργοποίησέ τα από τη «Διαχείριση κανόνων».');
    } catch (e) {
      line(`Σταμάτησε στο «${current}»: ${message(e)}. Ό,τι φαίνεται παραπάνω έχει γραφτεί· τα επόμενα όχι. Αν ήταν timeout, έλεγξε πρώτα αν γράφτηκε και αυτό.`, 'bad');
    }
    close.disabled = false;
    footer.replaceChildren(h('button', { textContent: 'Νέα σύγκριση', onclick: () => void start() }));
  };

  const start = async () => {
    footer.replaceChildren();
    pick.clear();
    created.clear();
    try {
      await readTarget();
      await loadTemplates();
      render();
    } catch (e) {
      status(`Δεν διαβάστηκε το gold: ${message(e)}. Δεν γράφτηκε τίποτα.`, true);
      footer.replaceChildren(h('button', { textContent: 'Δοκιμή ξανά', onclick: () => void start() }));
    }
  };
  await start();
}

export const myclaimTransferBookmarklet = () => `javascript:${encodeURIComponent(`void (${transferRules})((${transferCore})())`)}`;
