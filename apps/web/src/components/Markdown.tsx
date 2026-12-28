import { MouseEvent, useMemo } from 'react';
import { tr, useLang } from '../lib/i18n';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { SAFE_URI } from '../lib/url';
import { copyText } from './Code';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/*
 * Ασφάλεια (XSS) — δύο επίπεδα:
 *  1. Το marked ΔΕΝ περνάει raw HTML: ό,τι <tag> γράψει ο χρήστης εμφανίζεται ως κείμενο.
 *  2. Το DOMPurify καθαρίζει το τελικό HTML με αυστηρή λίστα: χωρίς script/iframe/form/style/svg,
 *     χωρίς inline style/event handlers, links μόνο http(s)/mailto/#/σχετικά.
 */
const PURIFY = {
  FORBID_TAGS: ['style', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'svg', 'math', 'link', 'meta', 'base'],
  FORBID_ATTR: ['style', 'srcset', 'formaction'],
  ALLOWED_URI_REGEXP: SAFE_URI,
};

// Εξωτερικά links: νέο tab χωρίς πρόσβαση στο window.opener / referrer.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && /^https?:/i.test(node.getAttribute('href') ?? '')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

// Κάθε code block αποκτά κουμπί «Αντιγραφή».
const md = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    // Raw HTML μέσα στο markdown → κείμενο, όχι HTML.
    html({ text }) {
      return escapeHtml(text);
    },
    code({ text, lang }) {
      const language = (lang ?? '').match(/^\S*/)?.[0] ?? '';
      return (
        `<div class="code-block">` +
        (language ? `<span class="code-lang">${escapeHtml(language)}</span>` : '') +
        `<button type="button" class="code-copy">Αντιγραφή</button>` +
        `<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ''}>${escapeHtml(text)}</code></pre></div>`
      );
    },
  },
});

/** Markdown → ασφαλές HTML (sanitized), με αντιγραφή σε code blocks. */
export function Markdown({ source }: { source: string }) {
  const [lang] = useLang();
  // τις μεταφράσεις τις γράφουν και χρήστες: μπαίνουν μετά το sanitize, άρα μόνο με escape
  const copyLabel = escapeHtml(tr('Αντιγραφή', lang));
  const html = useMemo(
    () =>
      DOMPurify.sanitize(md.parse(source, { async: false }) as string, PURIFY).replaceAll(
        '<button type="button" class="code-copy">Αντιγραφή</button>',
        () => `<button type="button" class="code-copy">${copyLabel}</button>`,
      ),
    [source, copyLabel],
  );

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.code-copy');
    const code = btn?.parentElement?.querySelector('code')?.textContent;
    if (!btn || code == null) return;
    void copyText(code).then(() => {
      btn.textContent = tr('Αντιγράφηκε', lang);
      btn.classList.add('done');
      setTimeout(() => {
        btn.textContent = tr('Αντιγραφή', lang);
        btn.classList.remove('done');
      }, 1600);
    });
  };

  return <div className="prose" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
