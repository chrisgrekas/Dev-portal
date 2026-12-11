import { Link } from 'react-router-dom';
import { Empty, Icon, Loading } from '../../components/ui';
import { timeAgo } from '../../lib/format';
import { CATEGORY_LABEL } from './wiki';
import { useWikiSummary } from './WikiLayout';
import { tr, useT } from '../../lib/i18n';

/** Δεξί pane όταν δεν έχει επιλεγεί τίποτα: σύντομη επισκόπηση. */
export default function WikiIndex() {
  const tx = useT();
  const summary = useWikiSummary();
  if (summary.isPending) return <Loading />;
  const s = summary.data;

  return (
    <div className="wiki-reading">
      <h1 className="wiki-pane-title">Wiki</h1>
      <p className="page-subtitle wiki-index-subtitle">{tx('Οδηγοί, γενικές πληροφορίες και rules — με τα πεδία myClaim / weDAT μέσα σε κάθε άρθρο.')}</p>

      <h2 className="day-title wiki-index-heading">{tx('Πρόσφατες αλλαγές')}</h2>
      {s && s.recent.length ? (
        <ul className="list">
          {s.recent.map((a) => (
            <li key={a.id}>
              <Link to={`/wiki/${a.id}`} className="list-row">
                <div className="list-main">
                  <div className="list-title">{a.title}</div>
                  <div className="list-sub">{tr(CATEGORY_LABEL[a.category])}</div>
                </div>
                <span className="list-time">{timeAgo(a.updatedAt)}</span>
                <Icon name="chevron" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title={tx('Δεν υπάρχουν άρθρα ακόμα')} />
      )}
    </div>
  );
}
