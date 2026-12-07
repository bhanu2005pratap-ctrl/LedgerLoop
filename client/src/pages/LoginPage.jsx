import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, Eye, EyeOff, LockKeyhole, Mail } from 'lucide-react';
import Button from '../components/Button';
import { FormField, TextInput } from '../components/FormField';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { getApiErrorMessage } from '../api/client';
import '../styles/email-verification.css';

export default function LoginPage() {
  const { login } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function update(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
    setError('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      await login({ email: form.email.trim(), password: form.password });
      toast('Welcome back. Your workspace is ready.');
      const from = location.state?.from;
      const destination = from?.pathname
        ? { pathname: from.pathname, search: from.search || '', hash: from.hash || '' }
        : '/dashboard';
      navigate(destination, { replace: true });
    } catch (requestError) {
      if (requestError.response?.data?.details?.code === 'EMAIL_NOT_VERIFIED') {
        const from = location.state?.from;
        const candidatePath = from?.pathname || '';
        const returnToPath = /^\/(join|invite)\/[A-Za-z0-9_-]{8,200}$/.test(candidatePath)
          ? candidatePath
          : '/dashboard';
        navigate(`/verify-email/pending?email=${encodeURIComponent(form.email.trim())}`, {
          replace: true,
          state: { returnToPath },
        });
        return;
      }
      setError(getApiErrorMessage(requestError, 'Unable to sign in. Check your details and try again.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-shell">
      <section className="auth-showcase">
        <div className="auth-showcase-top">
          <Link to="/login" className="brand-lockup auth-brand">
            <div className="brand-mark"><span>ll</span></div>
            <span>ledger<span className="brand-light">loop</span></span>
          </Link>
          <span className="auth-top-caption">A clearer way to share</span>
        </div>
        <div className="auth-showcase-content">
          <div className="showcase-pill"><span className="pill-pulse" /> SHARED SPENDING, SIMPLIFIED</div>
          <h1>Good with money.<br /><em>Better together.</em></h1>
          <p>Every shared expense, every balance, every settlement — all in one calm place.</p>
          <div className="showcase-proof">
            <div className="proof-checks"><span><Check size={14} /></span><span><Check size={14} /></span><span><Check size={14} /></span></div>
            <div><strong>Clarity for every group</strong><small>Trips · Homes · Everyday life</small></div>
          </div>
        </div>
        <div className="auth-showcase-bottom">
          <div className="showcase-orbit orbit-one" /><div className="showcase-orbit orbit-two" />
          <span>Thoughtful money management for real life.</span>
          <span>01 — 03</span>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-panel-top"><span className="mobile-auth-brand">ledger<span>loop</span></span><span>New to LedgerLoop? <Link to="/register" state={{ from: location.state?.from }}>Create account</Link></span></div>
        <div className="auth-form-wrap">
          <div className="auth-icon"><LockKeyhole size={20} /></div>
          <span className="eyebrow">WELCOME BACK</span>
          <h2>Sign in to your account</h2>
          <p className="auth-description">Pick up right where you left off.</p>

          <form className="auth-form" onSubmit={handleSubmit}>
            <FormField label="Email address">
              <div className="input-with-icon"><Mail size={17} /><TextInput name="email" type="email" autoComplete="email" placeholder="you@example.com" value={form.email} onChange={update} required maxLength={254} /></div>
            </FormField>
            <FormField label="Password">
              <div className="input-with-icon"><LockKeyhole size={17} /><TextInput name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="Enter your password" value={form.password} onChange={update} required /><button type="button" className="input-trailing-button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
            </FormField>
            <div className="forgot-password-row"><Link to="/forgot-password">Forgot password?</Link></div>
            {error && <div className="form-alert" role="alert">{error}</div>}
            <Button type="submit" className="auth-submit" loading={loading}>Sign in <ArrowRight size={17} /></Button>
          </form>
          <div className="auth-security-note"><LockKeyhole size={14} /><span>Your session is protected with secure token-based authentication.</span></div>
        </div>
        <div className="auth-panel-footer"><span>© {new Date().getFullYear()} LedgerLoop</span><span>Made for the moments you share.</span></div>
      </section>
    </div>
  );
}
