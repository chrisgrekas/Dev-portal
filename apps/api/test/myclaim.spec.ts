// Καθαρές συναρτήσεις της εισαγωγής από myClaim. Όλα τα δεδομένα είναι φανταστικά.
import { conditionText, parseMyclaimFile } from '../src/rules/myclaim-map';

describe('myClaim: conditionText', () => {
  it('is readable and never drops what it does not know', () => {
    const leaf = { operator: 'isNotNull', operands: [{ field: 'link', entity: 'FieldSet.1' }] };
    expect(conditionText({})).toBe('');
    expect(conditionText({ filter: [leaf] })).toBe('FieldSet.1.link isNotNull');
    expect(conditionText({ filter: [{ operator: 'or', operands: [leaf, { operator: 'eq', operands: [{ field: 'a' }, 5] }] }] }))
      .toBe('(FieldSet.1.link isNotNull) OR (a eq 5)');
    expect(conditionText({ filter: [{ ...leaf, negate: true }] })).toContain('"negate":true');
    expect(conditionText({ script: 'x' })).toBe('{"script":"x"}');
  });
});

describe('myClaim: σειρά βημάτων workflow', () => {
  it('ξεκινά από το opened και τελειώνει στο closed, ακόμα και με κύκλο· αφήνει έξω statuses άλλων πελατών', () => {
    const link = (id: number, statusType: string) => ({ workflow_id: 900, status_id: id, roles: ['INSURANCE'], statusType });
    const file = {
      format: 'devportal-myclaim-rules', version: 3, customerNumber: '1', rules: [], rulesets: [],
      statuses: [{ id: 2, name: 'Ανάθεση' }, { id: 4, name: 'Έλεγχος' }],
      workflows: [{ id: 900, name: 'Δοκιμή' }],
      statusDetails: [
        { id: 2, name: 'Ανάθεση', statusType: 'custom', parents: [link(1, 'opened')], children: [link(1, 'opened'), link(3, 'closed'), link(4, 'custom')] },
        { id: 4, name: 'Έλεγχος', statusType: 'custom', parents: [link(2, 'custom')], children: [link(3, 'closed')] },
        // κοινά statuses του myClaim: ξέρουν και statuses άλλων πελατών (99), που δεν μπαίνουν
        { id: 1, name: 'Αρχή', owner_id: null, statusType: 'opened', parents: [], children: [link(2, 'custom'), link(99, 'custom')] },
        { id: 3, name: 'Τέλος', owner_id: null, statusType: 'closed', parents: [link(4, 'custom'), link(99, 'custom')], children: [] },
      ],
    };
    const [wf] = parseMyclaimFile(Buffer.from(JSON.stringify(file))).workflows;
    expect(wf.statuses.map((s) => s.id)).toEqual(['1', '2', '4', '3']);
    expect(wf.transitions.some((t) => t.from === '99' || t.to === '99')).toBe(false);
  });
});

describe('myClaim: ενέργειες με ονόματα', () => {
  it('«Change Workflow» δείχνει το όνομα του workflow και «Apply Rule» το όνομα του rule', () => {
    const act = (automatedStrategy: string, values: object) => ({ automatedStrategy, params: { values } });
    const file = {
      format: 'devportal-myclaim-rules', version: 3, customerNumber: '1', rulesets: [], statuses: [], statusDetails: [],
      workflows: [{ id: 900, name: 'Δοκιμή' }],
      rules: [
        { id: 1, name: 'Κύριο', passed: [act('workflow', { workflowId: 900 }), act('workflow', { workflowId: 901 }), act('ApplyRuleStrategy', { rule: [2] })], failed: [act('ApplyRuleStrategy', { rule: [3] })] },
        { id: 2, name: 'Βοηθητικό', passed: [], failed: [] },
      ],
    };
    const [r] = parseMyclaimFile(Buffer.from(JSON.stringify(file))).rules;
    expect(r.actions.map((a) => [a.typeName, a.layout, a.content ?? a.targetRuleName])).toEqual([
      ['Change Workflow', 'text', '«Δοκιμή» (myClaim workflow 900)'],
      ['Change Workflow', 'text', 'myClaim workflow 901 (δεν είναι στη λίστα workflows του πελάτη)'],
      ['Apply Rule', 'rule_ref', 'Βοηθητικό'],
      ['Apply Rule', 'rule_ref', 'myClaim rule 3'],
    ]);
    expect(Object.values(r.ruleRefs)).toEqual(['2', '3']);
    expect(r.extra.actionOptions).toMatchObject({ [r.actions[0].id]: { workflowId: 900 } });
  });
});
