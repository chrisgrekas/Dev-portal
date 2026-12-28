import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { hasMissing, isMissingText, keysOf, LANGS, lookup, setOverrides, useLang, useT, type Lang, type TextMatch, type Translation } from '../lib/i18n';
import { getTranslateMode, setTranslateMode, useTranslateMode } from '../lib/translateMode';
import { Sheet } from './Sheet';
import { Button, Field } from './ui';

const QUERY_KEY = ['translations'];
const HIGHLIGHT = 'missing-translation';
const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort().join(' ');

/** Τα κείμενα κάτω από το ποντίκι: πρώτα το ορατό, μετά placeholder / tooltip. */
function textsAt(e: MouseEvent): string[] {
  const el = e.target as Element;
  const out: string[] = [];
  const add = (root: Node, hit: (n: Text) => boolean) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (hit(walker.currentNode as Text)) out.push((walker.currentNode as Text).data);
  };
  const under = (n: Text) => {
    const range = document.createRange();
    range.selectNodeContents(n);
    return [...range.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
  };
  if (el instanceof HTMLSelectElement) out.push(el.selectedOptions[0]?.text ?? '');
  else {
    add(el, under);
    // στο περιθώριο ενός κουμπιού, ή πάνω στο εικονίδιό του
    const control = el.closest('button, a');
    if (!out.length && control && control.textContent!.length < 200) add(control, () => true);
  }
  for (const attr of ['placeholder', 'title', 'aria-label']) out.push(el.closest(`[${attr}]`)?.getAttribute(attr) ?? '');
  return out;
}

function matchesAt(e: MouseEvent): TextMatch[] {
  const found = new Map<string, TextMatch>();
  for (const raw of textsAt(e)) {
    const s = raw.trim();
    // «Κώδικας · v2»: δύο κείμενα σε ένα
    const direct = keysOf(s);
    for (const m of direct.length ? direct : s.split(' · ').flatMap(keysOf)) found.set(m.key, m);
  }
  return [...found.values()];
}

/** Διακεκομμένη υπογράμμιση σε όσα δείχνονται στα ελληνικά επειδή λείπει η μετάφραση. Δεν αλλάζει το DOM. */
function useMissingHighlight(enabled: boolean) {
  useEffect(() => {
    if (!enabled || typeof Highlight === 'undefined' || !CSS.highlights) return;
    let frame = 0;
    const scan = () => {
      frame = 0;
      const ranges: Range[] = [];
      if (hasMissing()) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          const s = node.data.trim();
          if (!s || !(isMissingText(s) || s.split(' · ').some(isMissingText))) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          ranges.push(range);
        }
      }
      CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(scan);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    schedule();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      CSS.highlights.delete(HIGHLIGHT);
    };
  }, [enabled]);
}

/**
 * Φορτώνει τις μεταφράσεις των χρηστών και, για admin / editor, ανοίγει τη φόρμα μετάφρασης με δεξί κλικ:
 * πάντα σε όσα λείπουν, και σε όλα τα κείμενα του portal όσο είναι ανοιχτή η «Διόρθωση μεταφράσεων».
 * Shift + δεξί κλικ: το κανονικό μενού του browser.
 */
export function TranslateTool() {
  const { canEdit } = useAuth();
  const [lang] = useLang();
  const tx = useT();
  const mode = useTranslateMode();
  const [editing, setEditing] = useState<TextMatch[] | null>(null);
  const foreign = lang !== 'el';
  const active = foreign && canEdit;

  // αν αποτύχει, μένουν οι μεταφράσεις του κώδικα
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: () => api<Translation[]>('/translations'), enabled: foreign });
  useEffect(() => {
    if (query.data) setOverrides(query.data);
  }, [query.data]);

  useMissingHighlight(active);

  useEffect(() => {
    if (!active) return;
    const onContextMenu = (e: MouseEvent) => {
      if (e.shiftKey || !(e.target instanceof Element) || e.target.closest('dialog')?.querySelector('.translate-form')) return;
      const matches = matchesAt(e).filter((m) => m.missing || getTranslateMode());
      if (!matches.length) return;
      e.preventDefault();
      e.stopPropagation();
      setEditing(matches);
    };
    // capture: πριν από το μενού που έχουν τα βήματα του διαγράμματος
    document.addEventListener('contextmenu', onContextMenu, true);
    return () => document.removeEventListener('contextmenu', onContextMenu, true);
  }, [active]);

  if (!active) return null;
  return (
    <>
      {mode && (
        <div className="translate-bar" role="status">
          <span>{tx('Δεξί κλικ σε ένα κείμενο για διόρθωση')}</span>
          <Button size="sm" variant="secondary" onClick={() => setTranslateMode(false)}>
            Τέλος
          </Button>
        </div>
      )}
      {editing && <TranslateSheet matches={editing} lang={lang} onClose={() => setEditing(null)} />}
    </>
  );
}

function TranslateSheet({ matches, lang, onClose }: { matches: TextMatch[]; lang: Lang; onClose: () => void }) {
  const tx = useT();
  const qc = useQueryClient();
  const [key, setKey] = useState(matches[0].key);
  const current = lookup(key, lang) ?? '';
  const [draft, setDraft] = useState(current);
  const rows = qc.getQueryData<Translation[]>(QUERY_KEY) ?? [];
  const custom = rows.some((r) => r.lang === lang && r.key === key);
  const need = placeholders(key);
  const text = draft.trim();
  const wrongVars = text !== '' && placeholders(text) !== need;

  /** null = επιστροφή στη μετάφραση του κώδικα */
  const save = useMutation({
    mutationFn: (value: string | null) =>
      value === null
        ? api('/translations', { method: 'DELETE', query: { lang, key } })
        : api('/translations', { method: 'PUT', body: { lang, key, text: value } }),
    onSuccess: (_, value) => {
      qc.setQueryData<Translation[]>(QUERY_KEY, (old = []) => [
        ...old.filter((r) => r.lang !== lang || r.key !== key),
        ...(value === null ? [] : [{ lang, key, text: value }]),
      ]);
      onClose();
    },
  });

  return (
    <Sheet
      title={tx('Μετάφραση: {lang}', { lang: LANGS.find((l) => l.value === lang)!.label })}
      onClose={onClose}
      onSubmit={() => save.mutate(text)}
      submitDisabled={!text || wrongVars || text === current}
      busy={save.isPending}
      error={save.error}
      footer={
        custom && (
          <Button variant="plain" className="sheet-footer-start" disabled={save.isPending} onClick={() => save.mutate(null)}>
            {tx('Επαναφορά αρχικής')}
          </Button>
        )
      }
    >
      <div className="translate-form">
        <Field label={tx('Κείμενο στα ελληνικά')} htmlFor="tr-key">
          {matches.length > 1 ? (
            <select
              id="tr-key"
              className="select"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setDraft(lookup(e.target.value, lang) ?? '');
              }}
            >
              {matches.map((m) => (
                <option key={m.key}>{m.key}</option>
              ))}
            </select>
          ) : (
            <p className="translate-source" id="tr-key">
              {key}
            </p>
          )}
        </Field>
        <Field
          label={tx('Μετάφραση')}
          htmlFor="tr-text"
          hint={need && <span className={wrongVars ? 'translate-wrong' : undefined}>{tx('Κράτησε όπως είναι: {vars}', { vars: need })}</span>}
        >
          <textarea
            id="tr-text"
            className="input"
            rows={3}
            maxLength={1000}
            lang={lang}
            data-autofocus="true"
            value={draft}
            // μία γραμμή: Enter = αποθήκευση
            onChange={(e) => setDraft(e.target.value.replace(/\s*\n\s*/g, ' '))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
          />
        </Field>
        <p className="sheet-note">{tx('Ισχύει για όλους τους χρήστες του portal. Οι υπόλοιποι τη βλέπουν μόλις ανανεώσουν τη σελίδα.')}</p>
      </div>
    </Sheet>
  );
}
