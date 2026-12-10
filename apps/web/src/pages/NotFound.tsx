import { Link } from 'react-router-dom';
import { Empty } from '../components/ui';
import { useTitle } from '../lib/hooks';
import { T } from '../lib/i18n';

export default function NotFound() {
  useTitle('Δεν βρέθηκε');
  return (
    <Empty title="Η σελίδα δεν βρέθηκε">
      <Link to="/">
        <T>Αναζήτηση πελάτη</T>
      </Link>
    </Empty>
  );
}
