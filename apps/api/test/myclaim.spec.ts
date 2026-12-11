// Καθαρές συναρτήσεις της εισαγωγής από myClaim. Όλα τα δεδομένα είναι φανταστικά.
import { conditionText, parseMyclaimFile, type ConditionNames, type EntityName } from '../src/rules/myclaim-map';

describe('myClaim: conditionText', () => {
  it('is readable and never drops what it does not know', () => {
    const leaf = { operator: 'isNotNull', operands: [{ field: 'link', entity: 'FieldSet.1' }] };
    expect(conditionText({})).toBe('');
    expect(conditionText({ filter: [leaf] })).toBe('FieldSet.1.link\tδεν είναι κενό');
    expect(conditionText({ filter: [{ operator: 'or', operands: [leaf, { operator: 'eq', operands: [{ field: 'a' }, { constant: 5, type: 'number' }] }] }] }))
      .toBe('FieldSet.1.link\tδεν είναι κενό\nΉ\ta\teq\t5');
    expect(conditionText({ filter: [{ ...leaf, negate: true }] })).toContain('"negate":true');
    expect(conditionText({ script: 'x' })).toBe('{"script":"x"}');
  });

  it('με τα ονόματα πεδίων του αρχείου: «Εντολή εργασίας › Κατάσταση σε …», παρενθέσεις και ομάδες', () => {
    const names: ConditionNames = {
      entities: new Map<string, EntityName>([
        ['Claim', { title: 'Εντολή εργασίας', fields: { status: { title: 'Κατάσταση', list: { '10': 'Δοκιμή - Έναρξη*' } } } }],
        ['FieldSet.7', { title: 'Πρότυπο Α', fields: { flow: { title: 'flow (flow)' } } }],
      ]),
      groups: new Map([['Attachment', { title: 'Συνημμένα', fields: { doc: { title: 'Έγγραφο', list: { '3': 'Τιμολόγιο' } } }, aggregated: { count: { title: 'Ποσότητα' } } }]]),
      statuses: new Map([['11', 'Έλεγχος']]),
    };
    const field = (entity: string, f: string) => ({ entity, field: f });
    const condition = {
      groups: [{ source: 'Attachment', name: 'ΦΩΤΟ', filter: [{ operator: 'equal', operands: [{ field: 'doc' }, { constant: 3, type: 'number' }] }] }],
      filter: [
        { operator: 'in', operands: [field('Claim', 'status'), { constant: ['11', '10', '99'], type: 'list' }] },
        { operator: 'or', operands: [
          { operator: 'equal', operands: [field('FieldSet.7', 'flow'), { constant: 'Extra', type: 'string' }] },
          { operator: 'isNull', operands: [field('FieldSet.8', 'x')] },
        ] },
        { operator: 'greaterEqual', operands: [{ group: 'ΦΩΤΟ', field: 'count' }, { constant: 2, type: 'number' }] },
        { operator: 'equal', operands: [{ constant: '1', type: 'string' }, { constant: '1', type: 'string' }] },
      ],
    };
    expect(conditionText(condition, names).split('\n')).toEqual([
      'Ομάδα «ΦΩΤΟ»: Συνημμένα, όπου',
      '  Έγγραφο\t=\tΤιμολόγιο',
      '',
      // τα ονόματα statuses του αρχείου πρώτα, μετά η λίστα του πεδίου, αλλιώς ο κωδικός
      'Εντολή εργασίας › Κατάσταση\tσε\tΈλεγχος, Δοκιμή - Έναρξη*, myClaim #99',
      'ΚΑΙ\t(',
      '  Πρότυπο Α › flow (flow)\t=\tExtra',
      '  Ή\tFieldSet.8.x\tείναι κενό',
      ')',
      'ΚΑΙ\tΦΩΤΟ › Ποσότητα\t≥\t2',
      'ΚΑΙ\t1\t=\t1',
    ]);
  });
});

describe('myClaim: αρχείο έκδοσης 4 (ονόματα πεδίων)', () => {
  it('SaveTemplateFields: ο κώδικας με γραμμές και το πρότυπο με το όνομά του· η συνθήκη με ονόματα', () => {
    const code = 'function pad(n) {\n  return n;\n}';
    const file = {
      format: 'devportal-myclaim-rules', version: 4, customerNumber: '1', rulesets: [], statuses: [{ id: 11, name: 'Έλεγχος' }], statusDetails: [], workflows: [],
      conditionFields: {
        entities: { Claim: { title: 'Εντολή εργασίας', fields: { status: { title: 'Κατάσταση' } } }, 'FieldSet.7': { title: 'Πρότυπο Α', fields: {} } },
        groups: {},
      },
      rules: [{
        id: 1, name: 'Κύριο',
        condition: { filter: [{ operator: 'in', operands: [{ entity: 'Claim', field: 'status' }, { constant: ['11'], type: 'list' }] }] },
        passed: [
          { automatedStrategy: 'SaveTemplateFieldsStrategy', params: { values: { templateId: 7, valueToStore: code } } },
          { automatedStrategy: 'SaveTemplateFieldsStrategy', params: { values: { templateId: 8, valueToStore: 'x' } } },
        ],
        failed: [],
      }],
    };
    const [r] = parseMyclaimFile(Buffer.from(JSON.stringify(file))).rules;
    expect(r.error).toBeNull();
    expect(r.triggerCondition).toBe('Εντολή εργασίας › Κατάσταση\tσε\tΈλεγχος');
    expect(r.actions.map((a) => [a.layout, a.content, a.description])).toEqual([
      ['code', code, 'Πρότυπο: Πρότυπο Α (7)'],
      ['code', 'x', 'Πρότυπο: myClaim #8'],
    ]);
    expect(r.extra.actionOptions).toMatchObject({ [r.actions[0].id]: { templateId: 7 } });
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
  it('CustomTag και μέθοδος HTTP με τα ονόματα από τις λίστες του myClaim· χωρίς αυτά μένουν οι κωδικοί', () => {
    const act = (automatedStrategy: string, values: object) => ({ automatedStrategy, params: { values } });
    const parse = (listOptions: unknown) => parseMyclaimFile(Buffer.from(JSON.stringify({
      format: 'devportal-myclaim-rules', version: 4, customerNumber: '1', rulesets: [], statuses: [], statusDetails: [], workflows: [], listOptions,
      rules: [{ id: 1, name: 'Κύριο', failed: [], passed: [
        act('CustomTagStrategy_CLAIM', { customTagsOfClaim: ['7', '8'], CustomerRole: ['INSURANCE', 'REPAIRER', 'OTHER'], add_remove_replace: ['1'], extra: 'x' }),
        act('CallUrlStrategy', { url: 'https://api.example.com', http_methods: ['2'] }),
      ] }],
    }))).rules[0];

    const r = parse({ customTagsOfClaim: { 7: 'Δοκιμή\tΑ', 8: 5 }, add_remove_replace: { 1: 'Αφαίρεση' }, http_methods: { 2: 'POST JSON' }, bad: 'x' });
    expect(r.error).toBeNull();
    expect(r.actions[0]).toMatchObject({ layout: 'text', typeName: 'CustomTagStrategy_CLAIM' });
    expect(r.actions[0].content!.split('\n')).toEqual([
      'Χαρακτηριστικά\tΔοκιμή  Α, myClaim #8', 'Ρόλοι πελατών\tΑσφαλιστική εταιρεία, Συνεργείο, OTHER', 'Λειτουργία\tΑφαίρεση', 'extra\tx',
    ]);
    expect(r.actions[1].method).toBe('POST JSON');
    expect(r.extra.actionOptions).toMatchObject({ [r.actions[0].id]: { customTagsOfClaim: ['7', '8'], add_remove_replace: ['1'] }, [r.actions[1].id]: { http_methods: ['2'] } });

    const old = parse(undefined);
    expect(old.actions[0].content).toContain('Χαρακτηριστικά\tmyClaim #7, myClaim #8');
    expect(old.actions[0].content).toContain('Λειτουργία\tmyClaim #1');
    expect(old.actions[1].method).toBe('myClaim #2');
    expect(old.actions.map((a) => a.id)).toEqual(r.actions.map((a) => a.id)); // ίδια ενέργεια με ή χωρίς ονόματα
  });

  it('SendEmail και ShowMessage ως παράμετροι· μήνυμα με πολλές γραμμές δεν χάνει τίποτα', () => {
    const act = (automatedStrategy: string, values: object) => ({ automatedStrategy, params: { values } });
    const message = 'Πρώτη "γραμμή"\r\n\n\tτρίτη';
    const [r] = parseMyclaimFile(Buffer.from(JSON.stringify({
      format: 'devportal-myclaim-rules', version: 4, customerNumber: '1', rulesets: [], statuses: [], statusDetails: [], workflows: [],
      listOptions: { emailTemplateId: { 5: 'Ενημέρωση' } },
      rules: [{ id: 1, name: 'Κύριο', failed: [], passed: [
        act('SendEmailStrategy', { emailTemplateId: [5], to: ['EXPERT:COMPANY', ' a@example.com', 'INSURANCE:USERS', 'OTHER:THING'], cc: {}, bcc: ['b@example.com'] }),
        act('SendEmailStrategy', { emailTemplateId: [6], to: ['a@example.com'] }),
        act('ShowMessageStrategy', { message, title: 'Προσοχή', MessageMode: ['POPUP'], MessageType: ['error'], owner: false }),
        act('ShowMessageStrategy', { title: 'χωρίς μήνυμα' }),
      ] }],
    }))).rules;
    expect(r.error).toBeNull();
    expect(r.actions.map((a) => [a.typeName, a.layout])).toEqual([['SendEmail', 'text'], ['SendEmail', 'text'], ['ShowMessage', 'text'], ['ShowMessage', 'code']]);
    expect(r.actions[0].content).toBe('Πρότυπο email\tΕνημέρωση\nΠρος\tΠραγματογνώμονας (εταιρεία), a@example.com, Ασφαλιστική εταιρεία (χρήστες), OTHER (THING)\nBCC\tb@example.com');
    expect(r.actions[1].content).toBe('Πρότυπο email\tmyClaim #6\nΠρος\ta@example.com');
    expect(r.actions[2].content).toBe('Εμφάνιση\tPOPUP\nΤύπος\tΣφάλμα\nΤίτλος\tΠροσοχή\nΜήνυμα\tΠρώτη "γραμμή"\n\t\n\t  τρίτη');
    expect(r.extra.actionOptions).toMatchObject({ [r.actions[0].id]: { emailTemplateId: [5] }, [r.actions[2].id]: { message } });
  });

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
