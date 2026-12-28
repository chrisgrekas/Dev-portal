// Γράφει ποια κείμενα του portal δεν έχουν μετάφραση στον κώδικα. Δεν σταματά το build: ό,τι λείπει δείχνεται στα
// ελληνικά και συμπληρώνεται με δεξί κλικ. Όσες μεταφράσεις γράφτηκαν από το portal είναι στη βάση και δεν τις βλέπει.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const load = async (name) => {
  const { outputText } = ts.transpileModule(readFileSync(join(SRC, 'lib', `${name}.ts`), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
};

const LANGS = ['en', 'it', 'de', 'fr', 'es'];
const { TEXTS, TEXT_INDEX } = await load('i18n-texts');
const dicts = Object.fromEntries(await Promise.all(LANGS.map(async (l) => [l, (await load(`i18n-${l}`))[l.toUpperCase()]])));

// κείμενα που ζητάει ο κώδικας με tx('…') / msg('…') / tr('…')
const used = new Set();
for (const file of readdirSync(SRC, { recursive: true }).map(String)) {
  if (!/\.tsx?$/.test(file) || /[\\/]i18n[^\\/]*$/.test(file)) continue;
  for (const m of readFileSync(join(SRC, file), 'utf8').matchAll(/\b(?:tx|msg|tr)\(\s*'((?:[^'\\]|\\.)+)'/g)) used.add(m[1].replace(/\\(.)/g, '$1'));
}

const keys = new Set([...Object.keys(dicts.en), ...Object.keys(TEXTS), ...used]);
let total = 0;
for (const l of LANGS) {
  const missing = [...keys].filter((k) => !(dicts[l][k] || TEXTS[k]?.[TEXT_INDEX[l]]));
  total += missing.length;
  if (missing.length) console.warn(`i18n: λείπουν ${missing.length} μεταφράσεις (${l}):\n${missing.map((k) => `  - ${k}`).join('\n')}`);
}
if (!total) console.log(`i18n: όλα τα κείμενα (${keys.size}) έχουν μετάφραση σε ${LANGS.length} γλώσσες.`);
