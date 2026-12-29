import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Customer, Page } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { CustomerSheet } from '../../components/CustomerSheet';
import { Badge, Button, Empty, Icon, PageHeader, Pagination, Resource, SearchField, Section, Toolbar } from '../../components/ui';
import { CUSTOMER_TYPE_LABEL } from '../../lib/format';
import { useListParams, useTitle } from '../../lib/hooks';
import { useT } from '../../lib/i18n';

export default function CustomersPage() {
  const tx = useT();
  useTitle(tx('Πελάτες'));
  return (
    <>
      <PageHeader title={tx('Πελάτες')} />
      <CustomerList />
    </>
  );
}

const PAGE_SIZE = 25;

/** Όλοι οι πελάτες με αναζήτηση: στη σελίδα «Πελάτες» και στις Ρυθμίσεις. */
export function CustomerList() {
  const tx = useT();
  const { canEdit } = useAuth();
  const lp = useListParams();
  const search = lp.get('q') ?? '';
  const [creating, setCreating] = useState(false);
  const query = useQuery({
    queryKey: ['customers', { search, page: lp.page }],
    queryFn: () => api<Page<Customer>>('/customers', { query: { search, page: lp.page, pageSize: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });

  return (
    <Section
      actions={
        canEdit && (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} />
            Νέος πελάτης
          </Button>
        )
      }
    >
      <Toolbar>
        <SearchField value={search} onChange={(q) => lp.update({ q })} placeholder={tx('Αναζήτηση σε όνομα ή αριθμό')} />
      </Toolbar>
      <Resource query={query}>
        {(data) =>
          data.items.length === 0 ? (
            <Empty title={search ? tx('Κανένα αποτέλεσμα') : tx('Δεν υπάρχουν πελάτες')} />
          ) : (
            <>
              <ul className={`list${query.isPlaceholderData ? ' is-stale' : ''}`}>
                {data.items.map((c) => (
                  <li key={c.id}>
                    <Link to={`/customers/${c.customerNumber}`} className="list-row">
                      <span className="mono home-recent-number">{c.customerNumber}</span>
                      <div className="list-main">
                        <div className="list-title">{c.name}</div>
                      </div>
                      {c.type && <Badge>{CUSTOMER_TYPE_LABEL[c.type]}</Badge>}
                      <Icon name="chevron" />
                    </Link>
                  </li>
                ))}
              </ul>
              <Pagination page={lp.page} pageSize={PAGE_SIZE} total={data.total} onPage={(page) => lp.update({ page })} />
            </>
          )
        }
      </Resource>
      {creating && <CustomerSheet onClose={() => setCreating(false)} />}
    </Section>
  );
}
