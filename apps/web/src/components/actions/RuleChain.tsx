import { useState } from 'react';
import { tr, useT } from '../../lib/i18n';
import { Link } from 'react-router-dom';
import type { RuleChainRef } from '../../api/types';
import { useCustomerContext } from '../../lib/customer';

const VISIBLE = 3;

function Pills({ rules, incoming }: { rules: RuleChainRef[]; incoming?: boolean }) {
  const tx = useT();
  const ctx = useCustomerContext();
  const [expanded, setExpanded] = useState(false);
  if (!rules.length) return <span className="chain-none">—</span>;
  const shown = expanded ? rules : rules.slice(0, VISIBLE);
  const hidden = rules.length - shown.length;
  return (
    <span className="chain-pills">
      {shown.map((r) => {
        // μονο απο FAIL: η κληση γινεται μονο οταν ΔΕΝ καλυπτονται τα κριτηρια (του rule που καλει)
        const failOnly = r.branches?.length > 0 && !r.branches.includes('pass');
        const title = failOnly
          ? tx(
              incoming
                ? '{name} — το καλεί μόνο όταν ΔΕΝ καλύπτονται τα κριτήρια (FAIL)'
                : '{name} — καλείται μόνο όταν ΔΕΝ καλύπτονται τα κριτήρια (FAIL)',
              { name: r.name },
            )
          : r.name;
        return (
          <Link key={r.id} to={ctx.link(`/rules/${r.id}`)} className="chain-pill mono" title={title}>
            {r.name}
            {failOnly && <span className="chain-branch">FAIL</span>}
          </Link>
        );
      })}
      {hidden > 0 && (
        <button type="button" className="chain-more" onClick={() => setExpanded(true)} aria-label={tr(`Εμφάνιση ακόμα ${hidden}`)}>
          +{hidden}
        </button>
      )}
    </span>
  );
}

/**
 * Αλυσίδα εκτέλεσης: ποια rules καλούν αυτό ← [τρέχον] → ποια καλεί.
 * Δεν πιάνει καθόλου χώρο όταν δεν υπάρχουν συνδέσεις.
 */
export function RuleChain({ name, calls, calledBy }: { name: string; calls: RuleChainRef[]; calledBy: RuleChainRef[] }) {
  const tx = useT();
  if (!calls.length && !calledBy.length) return null;
  return (
    <nav className="rule-chain" aria-label={tx('Αλυσίδα εκτέλεσης')}>
      <div className="chain-zone chain-in">
        <span className="chain-label">{tx('← Καλείται από')}</span>
        <Pills rules={calledBy} incoming />
      </div>
      <div className="chain-zone chain-current">
        <span className="chain-pill chain-self mono" aria-current="page">
          {name}
        </span>
      </div>
      <div className="chain-zone chain-out">
        <span className="chain-label">{tx('Καλεί →')}</span>
        <Pills rules={calls} />
      </div>
    </nav>
  );
}
