import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, LockKeyhole } from 'lucide-react';
import Button from '../components/Button';
import { FormField, TextInput } from '../components/FormField';
import { resetPasswordRequest } from '../api/auth';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import '../styles/email-verification.css';

function readToken(hash) {
  const fragment = String(hash || '').replace(/^#/, '');
  return new URLSearchParams(fragment).get('token') || '';
}

export default function ResetPasswordPage() {
  const location = useLocation();
  const { logout } = useAuth();
  const [token] = useState(() => readToken(location.hash));
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    // Remove the one-time credential from the visible address bar after reading it.
    if (window.location.hash.includes('token=')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    if (!token) {
      setError('This reset link is missing its token. Request a new password reset email.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Your passwords do not match.');
      return;
    }
    if (new TextEncoder().encode(password).length > 72) {
      setError('Password must be at most 72 bytes when encoded as UTF-8.');
      return;
    }

    setLoading(true);
    try {
      await resetPasswordRequest({ token, newPassword: password });
      // The backend increments tokenVersion; also clear this browser's stale JWT.
      logout();
      setComplete(true);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'This reset link could not be used. Request a new one and try again.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="email-verification-shell">
      <section className="email-verification-card password-reset-card">
        <Link to="/login" className="email-verification-brand"><span className="email-brand-mark">ll</span><span>ledger<strong>loop</strong></span></Link>
        <div className={`email-verification-icon ${complete ? 'email-verification-icon-success' : ''}`}>{complete ? <CheckCircle2 size={24} /> : <KeyRound size={24} />}</div>
        <span className="eyebrow">ACCOUNT SECURITY</span>
        <h1>{complete ? 'Password updated' : 'Choose a new password'}</h1>
        {complete ? (
          <>
            <div className="verification-success-message" role="status"><CheckCircle2 size={18} /><span>Your LedgerLoop password has been reset. For security, all previous sessions have been signed out.</span></div>
            <p className="email-verification-description">You can now sign in using your new password.</p>
            <Link className="password-reset-primary-link" to="/login">Continue to sign in</Link>
          </>
        ) : !token ? (
          <>
            <div className="form-alert" role="alert">This password reset link is invalid or missing its token.</div>
            <p className="email-verification-description">Request a fresh link and open it from the latest email.</p>
            <Link className="verification-inline-link" to="/forgot-password">Request a new reset link</Link>
          </>
        ) : (
          <>
            <p className="email-verification-description">Choose a new password with at least 8 characters. This link expires after 30 minutes and can only be used once.</p>
            <form className="verification-resend-form" onSubmit={handleSubmit}>
              <FormField label="New password" hint="Use at least 8 characters.">
                <div className="input-with-icon"><LockKeyhole size={17} /><TextInput type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={(event) => { setPassword(event.target.value); setError(''); }} minLength={8} required /><button type="button" className="input-trailing-button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
              </FormField>
              <FormField label="Confirm new password">
                <div className="input-with-icon"><LockKeyhole size={17} /><TextInput type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => { setConfirmPassword(event.target.value); setError(''); }} minLength={8} required /></div>
              </FormField>
              {error && <div className="form-alert" role="alert">{error}</div>}
              <Button type="submit" className="email-verification-submit" loading={loading}>Save new password</Button>
            </form>
          </>
        )}
        <div className="email-verification-footer"><Link to="/login"><ArrowLeft size={14} /> Back to sign in</Link><span>Keep your password private.</span></div>
      </section>
    </main>
  );
}
