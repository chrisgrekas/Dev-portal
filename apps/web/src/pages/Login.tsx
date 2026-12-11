import { FormEvent, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { errorMessage } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Logo } from '../components/Layout';
import { Button } from '../components/ui';
import { useTitle } from '../lib/hooks';
import { useT } from '../lib/i18n';

export default function Login() {
  const tx = useT();
  useTitle(tx('Σύνδεση'));
  const { user, ready, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!ready) return null;
  if (user) return <Navigate to={from} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <Logo size={56} />
        <h1>Dev Portal</h1>
        <p className="login-sub">{tx('Συνδέσου για να συνεχίσεις.')}</p>

        <div className="input-group">
          <input
            type="email"
            placeholder="Email"
            aria-label="Email"
            autoComplete="username"
            autoFocus
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            type="password"
            placeholder={tx('Κωδικός')}
            aria-label={tx('Κωδικός')}
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <Button type="submit" className="btn-block" busy={busy}>
          {tx('Σύνδεση')}
        </Button>
      </form>
    </div>
  );
}
