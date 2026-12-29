// Η καθαρή λογική της μεταφοράς παραγωγή -> gold (σελιδοδείκτης του web). Όλα τα δεδομένα είναι φανταστικά.
import { transferCore, type Visitor } from '../../web/src/lib/myclaimTransfer';

const core = transferCore();
const action = (automatedStrategy: string, values: object, types: Record<string, string | [string, string]>, more = {}) => ({
  automatedStrategy, ...more,
  params: { values, definitions: Object.entries(types).map(([key, t]) => (Array.isArray(t) ? { key, paramType: t[0], configResourceType: t[1] } : { key, paramType: t })) },
});
const visitor = (map: Record<string, string>, problems: string[] = [], fields: string[] = []): Visitor => ({
  ref: (k, id) => map[`${k}:${id}`] ?? id, problem: (t) => problems.push(t), field: (t, f) => fields.push(`${t}.${f}`),
});
const rule = {
  id: 1, uuid: 'A', owner_id: 5, name: 'Δοκιμή', active: true,
  condition: {
    groups: [{ name: 'g1', source: 'Attachment', filter: [{ operator: 'eq', operands: [{ field: 'document_id' }, { constant: 7, type: 'number' }] }] }],
    filter: [{ operator: 'or', operands: [
      { operator: 'in', operands: [{ entity: 'Claim', field: 'status' }, { constant: ['10', 11], type: 'array' }] },
      { operator: 'eq', operands: [{ entity: 'FieldSet.20', field: 'link' }, { constant: '10', type: 'string' }] },
    ] }],
  },
  passed: [
    action('CallUrlStrategy', { url: 'https://a.test/x', templateId: 20, method: '3', wait: true }, { url: 'STRING', templateId: 'TEMPLATE', method: 'LIST_SOURCE_TYPE', wait: 'BOOLEAN' }, { successRule_id: 2 }),
    action('SetStatus', { status: [10] }, { status: ['LIST_CONFIG_RESOURCE', 'STATUS'] }),
  ],
  failed: [action('SendEmail', { to: ['a@b.test'], text: 'γεια' }, { to: 'EMAIL_ADDRESS_FIELD', text: 'STRING' })],
};

describe('μεταφορά myClaim', () => {
  it('αλλάζει κάθε id στη θέση του, κρατά τον τύπο και δεν πειράζει ίδιους αριθμούς αλλού', () => {
    const problems: string[] = [];
    const fields: string[] = [];
    const before = JSON.stringify(rule);
    const out = core.visitRule(rule, { '#Attachment.document_id': { 7: 'Τιμολόγιο' } },
      visitor({ 'status:10': '110', 'status:11': '111', 'template:20': '220', 'rule:2': '302', 'option:method:3': '4', 'field:#Attachment.document_id:7': '77' }, problems, fields));
    expect(problems).toEqual([]);
    expect(fields).toEqual(['20.link']);
    expect(out.condition.groups[0].filter[0].operands[1].constant).toBe(77);
    const [inStatus, link] = out.condition.filter[0].operands;
    expect(inStatus.operands[1].constant).toEqual(['110', 111]);
    expect(link.operands).toEqual([{ entity: 'FieldSet.220', field: 'link' }, { constant: '10', type: 'string' }]);
    expect(out.passed[0]).toMatchObject({ successRule_id: 302, params: { values: { url: 'https://a.test/x', templateId: 220, method: '4', wait: true } } });
    expect(out.passed[1].params.values.status).toEqual([110]);
    expect(JSON.stringify(rule)).toBe(before);
  });

  it('ό,τι δεν αναγνωρίζει το λέει, δεν το περνά σιωπηλά', () => {
    const problems: string[] = [];
    const run = (r: object) => core.visitRule(r, {}, visitor({}, problems));
    run({ passed: [action('X', { spo: '1' }, { spo: 'SPO_PROFILE' }), action('Y', { other: 1 }, {})] });
    run({ condition: { filter: [{ operator: 'eq', negate: true, operands: [] }] } });
    run({ condition: { script: 'x' } });
    core.visitRuleset({ rules: [], processFeature: { ruleSetId: 1 } }, visitor({}, problems));
    expect(problems).toHaveLength(5);
  });

  it('ruleset: ids, και διαφορές χωρίς id / σειρά statuses / αριθμό αντί για κείμενο', () => {
    const next = core.visitRuleset({ id: 1, name: 'R', rules: [1, 2], statuses: [10, 11], active: true }, visitor({ 'rule:1': '301', 'rule:2': '302', 'status:10': '110', 'status:11': '111' }));
    expect(core.diffRuleset({ id: 9, name: 'R', rules: [301, 302], statuses: [111, 110], active: false, weekdays: null }, next)).toEqual([]);
    expect(core.diffRuleset({ id: 9, name: 'R', rules: [302, 301], statuses: [110, 111] }, next).map((d) => d.label)).toEqual(['rules']);
    expect(core.rulesetPayload(next, null, 'U')).toMatchObject({ uuid: 'U', active: false, owner_id: null, rules: [301, 302], statuses: ['110', '111'] });
    expect(core.rulesetPayload(next, { id: 9, uuid: 'G', owner_id: 6, active: true }, 'U')).toMatchObject({ id: 9, uuid: 'G', owner_id: 6, active: true });
  });

  it('οι διαφορές δείχνουν ονόματα, η σύγκριση μένει στα ids', () => {
    const named = { ref: (k: string, id: string) => `${k} ${id}` };
    const [a, b] = [{ statuses: [10], rules: [1], status_id: 3 }, { statuses: [11], rules: ['1'], status_id: 3 }];
    expect(core.diffRuleset(a, b, core.visitRuleset(a, named), core.visitRuleset(b, named))).toEqual([{ label: 'statuses', before: 'status 10', after: 'status 11' }]);
    const other = core.clone(rule);
    other.passed[1].params.values = { status: [12] } as never;
    expect(core.diffRule(rule, other, core.visitRule(rule, {}, named), core.visitRule(other, {}, named)))
      .toEqual([{ label: 'PASS 2 › SetStatus › status', before: expect.stringContaining('status 10'), after: expect.stringContaining('status 12') }]);
  });

  it('rule: διαφορές ανά παράμετρο και το id δεν ακολουθεί σε νέο', () => {
    const now = core.clone(rule);
    Object.assign(now, { id: 99, uuid: 'Z', active: false });
    expect(core.diffRule(now, rule)).toEqual([]);
    now.passed[0].params.values = { ...now.passed[0].params.values, url: 'https://gold.test' } as never;
    now.failed = [];
    expect(core.diffRule(now, rule).map((d) => d.label)).toEqual(['PASS 1 › CallUrl › url', 'FAIL 1']);
    expect(JSON.parse(JSON.stringify(core.rulePayload(rule, null, 'U')))).not.toHaveProperty('id');
  });

  it('εγκρίσεις: URLs, παραλήπτες και κλειδιά, με επεξεργασία', () => {
    const found = core.externals(rule);
    expect(found.map((e) => e.label)).toEqual(['CallUrlStrategy'.replace('Strategy', '') + ' › url', 'SendEmail › to']);
    const headers = { passed: [action('CallUrlStrategy', { h: { 'X-Api-Key': 'φανταστικό' }, role: 'x' }, { h: 'JSON_DATA', role: 'STRING' })] };
    expect(core.externals(headers).map((e) => e.param)).toEqual(['h']);
    const edited = core.withEdits(rule, new Map([[found[1].id, core.fromText('c@d.test\n\n e@f.test ', found[1].value)]]));
    expect(edited.failed[0].params.values.to).toEqual(['c@d.test', 'e@f.test']);
    expect(rule.failed[0].params.values).toMatchObject({ to: ['a@b.test'] });
    expect(() => core.fromText('{', { a: 1 })).toThrow();
  });

  it('οδηγίες: παραγωγή -> gold όπου είναι γνωστό, αλλιώς λέει τι να ελεγχθεί', () => {
    const e = { value: '', param: 'url', strategy: 'CallUrlStrategy' };
    const tip = (value: unknown, known: string[] = [], strategy = e.strategy) => core.advise({ ...e, strategy }, value, known);
    expect(tip('https://www.dat.de/myClaim/x').swaps).toEqual([{ from: 'www.dat.de', to: 'gold.dat.de' }]);
    expect(core.withHost('https://www.dat.de/x?u=https://www.dat.de.evil.test', 'www.dat.de', 'gold.dat.de')).toBe('https://gold.dat.de/x?u=https://www.dat.de.evil.test');
    expect(tip('https://api.test-x.gr/a').swaps).toEqual([]);
    expect(tip('https://val.gr/a', ['gold.val.gr']).swaps).toEqual([{ from: 'val.gr', to: 'gold.val.gr' }]);
    expect(tip('https://val.gr/a')).toMatchObject({ swaps: [], tips: [expect.stringContaining('Δεν ξέρω δοκιμαστική')] });
    expect(tip('https://gold.val.gr/a').tips[0]).toContain('ήδη δοκιμαστικό');
    expect(tip(['a@b.test'], [], 'SendEmail').tips[0]).toContain('email');
    expect(tip({ 'x-functions-key': 'φανταστικό' }).tips[0]).toContain('κλειδί');
  });

  it('οδηγίες προς παραγωγή: gold -> www, δοκιμαστικά που δεν έχουν ζευγάρι τα λέει', () => {
    const tip = (value: unknown, known: string[] = []) => core.advise({ value: '', param: 'url', strategy: 'CallUrlStrategy' }, value, known, true);
    expect(tip('https://gold.dat.de/x').swaps).toEqual([{ from: 'gold.dat.de', to: 'www.dat.de' }]);
    expect(tip('https://gold.val.gr/a', ['gold.val.gr', 'val.gr']).swaps).toEqual([{ from: 'gold.val.gr', to: 'val.gr' }]);
    expect(tip('https://gold.val.gr/a', ['gold.val.gr'])).toMatchObject({ swaps: [], tips: [expect.stringContaining('μοιάζει δοκιμαστικό')] });
    expect(tip('https://www.dat.de/x')).toMatchObject({ swaps: [], tips: [expect.stringContaining('σωστή διεύθυνση')] });
  });

  it('σειρά: πρώτα όσα καλούνται, οι κύκλοι χωριστά', () => {
    const needs: Record<string, string[]> = { a: ['b'], b: ['c', 'έξω'], c: [], d: ['e'], e: ['d'] };
    expect(core.order(Object.keys(needs), (id) => needs[id])).toEqual({ sorted: ['c', 'b', 'a'], cycle: ['d', 'e'] });
  });
});
