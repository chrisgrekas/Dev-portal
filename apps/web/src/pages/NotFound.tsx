import { Link } from 'react-router-dom';
import { Empty } from '../components/ui';
import { useTitle } from '../lib/hooks';
import { T, useT } from '../lib/i18n';

export default function NotFound() {
  const tx = useT();
  useTitle(tx('Δεν βρέθηκε'));
  return (
    <Empty title={tx('Η σελίδα δεν βρέθηκε')}>
      <Link to="/">
        <T>Αναζήτηση πελάτη</T>
      </Link>
    </Empty>
  );
}
