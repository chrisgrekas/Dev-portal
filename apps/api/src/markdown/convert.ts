// Μετατροπή αρχείου (.md / .docx) σε markdown. Καθαρές συναρτήσεις, χωρίς Nest, για να ελέγχονται εύκολα.
import { BadRequestException } from '@nestjs/common';
import * as mammoth from 'mammoth';
import TurndownService from 'turndown';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { gfm } = require('turndown-plugin-gfm') as { gfm: TurndownService.Plugin };

export interface ConvertResult {
  markdown: string;
  /** π.χ. «Παραλείφθηκαν 2 εικόνες» — εμφανίζονται στον χρήστη πάνω από τον editor */
  warnings: string[];
}

export const UNSUPPORTED_MESSAGE = 'Υποστηρίζονται μόνο αρχεία .md και .docx / Only .md and .docx files are supported';
export const LEGACY_DOC_MESSAGE =
  'Τα παλιά αρχεία .doc δεν υποστηρίζονται — αποθήκευσέ το ως .docx / Legacy .doc files are not supported, save as .docx';
export const NOT_UTF8_MESSAGE = 'Το αρχείο δεν είναι έγκυρο κείμενο UTF-8 / The file is not valid UTF-8 text';
export const BAD_DOCX_MESSAGE = 'Το αρχείο .docx δεν διαβάζεται / The .docx file could not be read';

// οι πρωτοι bytes καθε τυπου: το docx ειναι zip (PK..), το παλιο doc ειναι OLE (D0 CF 11 E0)
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const startsWith = (buf: Buffer, magic: number[]) => buf.length >= magic.length && magic.every((b, i) => buf[i] === b);

/** Windows γραμμές -> \n και χωρίς κενές γραμμές στο τέλος */
const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\s+$/, '') + '\n';

export async function convertToMarkdown(fileName: string, buf: Buffer): Promise<ConvertResult> {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? '';
  // και το «αναφορα.docx» που ειναι στην πραγματικοτητα .doc μετονομασμενο
  if (ext === 'doc' || startsWith(buf, OLE_MAGIC)) throw new BadRequestException(LEGACY_DOC_MESSAGE);
  if (ext === 'md' || ext === 'markdown') return { markdown: fromMarkdownFile(buf), warnings: [] };
  if (ext === 'docx') return fromDocx(buf);
  throw new BadRequestException(UNSUPPORTED_MESSAGE);
}

function fromMarkdownFile(buf: Buffer): string {
  let text: string;
  try {
    // fatal: true = πεταει λαθος σε ακυρα bytes αντι να βαζει �
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buf);
  } catch {
    throw new BadRequestException(NOT_UTF8_MESSAGE);
  }
  // NUL δεν υπαρχει σε κειμενο· σημαινει δυαδικο αρχειο με καταληξη .md
  if (text.includes('\u0000')) throw new BadRequestException(NOT_UTF8_MESSAGE);
  return text.trim() ? tidy(text) : '';
}

async function fromDocx(buf: Buffer): Promise<ConvertResult> {
  if (!startsWith(buf, ZIP_MAGIC)) throw new BadRequestException(BAD_DOCX_MESSAGE);
  let images = 0;
  let html: string;
  try {
    const out = await mammoth.convertToHtml(
      { buffer: buf },
      {
        // οι εικονες θα γινονταν base64 μεσα στο κειμενο (τεραστιο). τις μετραμε και τις πεταμε
        convertImage: mammoth.images.imgElement(async () => {
          images++;
          return { src: '' };
        }),
      },
    );
    html = out.value;
  } catch {
    throw new BadRequestException(BAD_DOCX_MESSAGE);
  }
  const markdown = htmlToMarkdown(promoteHeaderRows(html));
  const warnings = images ? [`Παραλείφθηκ${images === 1 ? 'ε 1 εικόνα' : `αν ${images} εικόνες`} (δεν αποθηκεύονται εικόνες στην περιγραφή)`] : [];
  return { markdown: markdown.trim() ? tidy(markdown) : '', warnings };
}

/**
 * Το Word δεν σημειώνει πάντα γραμμή επικεφαλίδας, και τότε το mammoth βγάζει μόνο <td>. Το GFM όμως θέλει
 * επικεφαλίδα (αλλιώς ο πίνακας μένει HTML). Η πρώτη γραμμή κάθε πίνακα γίνεται <th>.
 */
function promoteHeaderRows(html: string) {
  return html.replace(/<table>(\s*(?:<thead>|<tbody>)?\s*)<tr>([\s\S]*?)<\/tr>/g, (m, pre: string, row: string) =>
    row.includes('<th') ? m : `<table>${pre}<tr>${row.replace(/<td(\s|>)/g, '<th$1').replace(/<\/td>/g, '</th>')}</tr>`,
  );
}

function htmlToMarkdown(html: string) {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '_' });
  td.use(gfm);
  td.remove('img');
  // Κελί πίνακα: το mammoth βάζει <p> μέσα στα κελιά, που θα έσπαγαν τη γραμμή του πίνακα σε markdown.
  // (οι κανονες που προστιθενται αργοτερα εχουν προτεραιοτητα απο του gfm)
  td.addRule('flatCell', {
    filter: ['th', 'td'],
    replacement: (content, node) => {
      const cell = content.replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim();
      const first = node.parentNode ? Array.prototype.indexOf.call(node.parentNode.childNodes, node) === 0 : true;
      return `${first ? '| ' : ' '}${cell} |`;
    },
  });
  return td.turndown(html);
}
