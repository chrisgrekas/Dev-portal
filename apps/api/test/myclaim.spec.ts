// Καθαρές συναρτήσεις της εισαγωγής από myClaim. Όλα τα δεδομένα είναι φανταστικά.
import { conditionText } from '../src/rules/myclaim-map';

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
