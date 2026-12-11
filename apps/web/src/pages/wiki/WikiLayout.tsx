import { useState } from 'react';
import { NavLink, Outlet, useMatch } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { WikiCategory, WikiSummary } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../components/ui';
import { T, tr, useT } from '../../lib/i18n';
import { MOD_KEY } from '../../lib/customer';
import { useTitle } from '../../lib/hooks';
import { ArticleSheet } from './WikiSheets';

export const useWikiSummary = () =>
  useQuery({ queryKey: ['wiki', 'summary'], queryFn: () => api<WikiSummary>('/wiki/summary'), staleTime: 30_000 });

const SECTIONS: { title: string; categories: WikiCategory[] }[] = [
  { title: 'Οδηγοί', categories: ['guide'] },
  { title: 'Γενικά & Rules', categories: ['general', 'rules'] },
];

const norm = (s: string) => s.toLocaleLowerCase('el').normalize('NFD').replace(/\p{Diacritic}/gu, '');

/**
 * Apple-style split view: μόνιμο sidebar αριστερά (φίλτρο + ενότητες άρθρων), περιεχόμενο δεξιά.
 * Τα πεδία myClaim / weDAT ζουν μέσα σε κάθε άρθρο — δεν υπάρχει ξεχωριστός κατάλογος.
 * Σε στενές οθόνες το sidebar φαίνεται μόνο στην αρχική του wiki.
 */
export default function WikiLayout() {
  const tx = useT();
  useTitle('Wiki');
  const { canEdit } = useAuth();
  const isIndex = useMatch({ path: '/wiki', end: true }) !== null;
  const summary = useWikiSummary();
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const f = norm(filter.trim());

  const articles = (summary.data?.articles ?? []).filter((a) => !f || norm(a.title).includes(f));
  const nothing = f && articles.length === 0;

  return (
    <div className={`wiki-split${isIndex ? ' at-index' : ''}`}>
      <aside className="wiki-sidebar" aria-label="Wiki">
        <div className="wiki-sidebar-head">
          <h1 className="wiki-sidebar-title">Wiki</h1>
          <div className="search-field wiki-filter">
            <Icon name="search" size={14} />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={tx('Φίλτρο')} aria-label={tx('Φίλτρο')} />
            {filter && (
              <button type="button" className="search-clear" aria-label={tr('Καθαρισμός')} onClick={() => setFilter('')}>
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        </div>

        <nav className="wiki-nav">
          {SECTIONS.map((s) => {
            const items = articles.filter((a) => s.categories.includes(a.category));
            return (
              <div className="wiki-nav-section" key={s.title}>
                <div className="wiki-nav-heading">{tr(s.title)}</div>
                {items.length ? (
                  items.map((a) => (
                    <NavLink key={a.id} to={`/wiki/${a.id}`} className={({ isActive }) => `wiki-nav-item${isActive ? ' active' : ''}`}>
                      {a.title}
                    </NavLink>
                  ))
                ) : (
                  <span className="wiki-nav-empty">{summary.isPending ? '…' : f ? '—' : tx('Κανένα άρθρο')}</span>
                )}
              </div>
            );
          })}
          {nothing && (
            <p className="wiki-nav-hint">
              {tx('Για αναζήτηση μέσα στο περιεχόμενο και στα πεδία:')} <kbd className="kbd">{MOD_KEY} K</kbd>
            </p>
          )}
        </nav>

        {canEdit && (
          <div className="wiki-sidebar-foot">
            <button type="button" className="link-btn" onClick={() => setCreating(true)}>
              <Icon name="plus" size={13} />
              <T>Άρθρο</T>
            </button>
          </div>
        )}
      </aside>

      <section className="wiki-pane">
        <Outlet />
      </section>

      {creating && <ArticleSheet onClose={() => setCreating(false)} />}
    </div>
  );
}
