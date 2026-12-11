// Η συνθήκη ενός rule όπως τη γράφει η εισαγωγή από myClaim: ένας όρος ανά γραμμή, «πεδίο⇥τελεστής⇥τιμή»,
// με «ΚΑΙ⇥» / «Ή⇥» μπροστά και δύο κενά εσοχή ανά παρένθεση. Ό,τι άλλο (π.χ. γραμμένο με το χέρι) μένει απλό κείμενο.

export type ConditionLine =
  | { kind: 'term'; depth: number; join: string | null; field: string; op: string; value: string }
  | { kind: 'text'; depth: number; join: string | null; text: string };

const JOINS = new Set(['ΚΑΙ', 'Ή']);

/** Παράμετροι ενέργειας από την εισαγωγή myClaim: «όνομα⇥τιμή» σε κάθε γραμμή· γραμμή που ξεκινά με ⇥ συνεχίζει την τιμή. null = απλό κείμενο. */
export function parseParams(content: string): { name: string; value: string }[] | null {
  const rows: { name: string; value: string }[] = [];
  for (const line of content.split('\n')) {
    const parts = line.split('\t');
    if (parts.length !== 2 || parts[0].startsWith(' ')) return null;
    if (parts[0]) rows.push({ name: parts[0], value: parts[1] });
    else if (rows.length) rows[rows.length - 1].value += `\n${parts[1]}`;
    else return null;
  }
  return rows;
}

/** null = δεν είναι σε αυτή τη μορφή, άρα δείχνεται όπως είναι */
export function parseCondition(condition: string): ConditionLine[] | null {
  if (!condition.includes('\t')) return null;
  return condition.split('\n').map((raw): ConditionLine => {
    const indent = /^ */.exec(raw)![0].length;
    const parts = raw.slice(indent).split('\t');
    const join = parts.length > 1 && JOINS.has(parts[0]) ? parts.shift()! : null;
    const depth = Math.floor(indent / 2);
    if (parts.length < 2) return { kind: 'text', depth, join, text: parts[0] ?? '' };
    return { kind: 'term', depth, join, field: parts[0], op: parts[1], value: parts.slice(2).join(' ') };
  });
}
