import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, Eye, EyeOff, LockKeyhole, Mail, UserRound } from 'lucide-react';
import Button from '../components/Button';
import { FormField, TextInput } from '../components/FormField';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { getApiErrorMessage } from '../api/client';

export default function RegisterPage() {
  const { register } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirmPassword: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function update(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
    setError('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (form.password !== form.confirmPassword) {
      setError('Your passwords do not match.');
      return;
    }
    if (new TextEncoder().encode(form.password).length > 72) {
      setError('Password must be at most 72 bytes.');
      return;
    }

    setLoading(true);
    setError('');
    try {
      const from = location.state?.from;
      const candidatePath = from?.pathname || '';
      const returnToPath = /^\/(join|invite)\/[A-Za-z0-9_-]{8,200}$/.test(candidatePath)
        ? candidatePath
        : '/dashboard';
      const result = await register({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        returnToPath,
      });
      toast(result.emailSent
        ? 'Account created. Check your email to verify your address.'
        : 'Account created. Email delivery needs attention before you can sign in.');
      navigate(`/verify-email/pending?email=${encodeURIComponent(form.email.trim())}`, {
        replace: true,
        state: {
          emailSent: result.emailSent,
          returnToPath,
          debugVerificationUrl: result.debugVerificationUrl || null,
        },
      });
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Unable to create your account. Please try again.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-shell auth-shell-register">
      <section className="auth-showcase">
        <div className="auth-showcase-top">
          <Link to="/register" className="brand-lockup auth-brand"><div className="brand-mark"><span>ll</span></div><span>ledger<span className="brand-light">loop</span></span></Link>
          <span className="auth-top-caption">A clearer way to share</span>
        </div>
        <div className="auth-showcase-content">
          <div className="showcase-pill"><span className="pill-pulse" /> LESS SETTLING UP. MORE LIVING.</div>
          <h1>Make shared<br /><em>spending simple.</em></h1>
          <p>Bring your people, plans and payments together. The math stays clear, so the moments stay yours.</p>
          <div className="auth-benefits">
            <div><span><Check size={14} /></span><strong>Fair splits, your way</strong></div>
            <div><span><Check size={14} /></span><strong>Balances that make sense</strong></div>
            <div><span><Check size={14} /></span><strong>Easy, transparent settlements</strong></div>
          </div>
        </div>
        <div className="auth-showcase-bottom"><div className="showcase-orbit orbit-one" /><div className="showcase-orbit orbit-two" /><span>Designed for the people you share life with.</span><span>02 — 03</span></div>
      </section>

      <section className="auth-panel">
        <div className="auth-panel-top"><span className="mobile-auth-brand">ledger<span>loop</span></span><span>Already a member? <Link to="/login" state={{ from: location.state?.from }}>Sign in</Link></span></div>
        <div className="auth-form-wrap register-form-wrap">
          <div className="auth-icon"><UserRound size={20} /></div>
          <span className="eyebrow">GET STARTED</span>
          <h2>Create your account</h2>
          <p className="auth-description">A little setup. A lot less back-and-forth.</p>
          <form className="auth-form" onSubmit={handleSubmit}>
            <FormField label="Full name"><div className="input-with-icon"><UserRound size={17} /><TextInput name="name" autoComplete="name" placeholder="Your name" value={form.name} onChange={update} minLength={2} maxLength={80} required /></div></FormField>
            <FormField label="Email address"><div className="input-with-icon"><Mail size={17} /><TextInput name="email" type="email" autoComplete="email" placeholder="you@example.com" value={form.email} onChange={update} maxLength={254} required /></div></FormField>
            <FormField label="Password" hint="Use at least 8 characters."><div className="input-with-icon"><LockKeyhole size={17} /><TextInput name="password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder="Create a password" value={form.password} onChange={update} minLength={8} required /><button type="button" className="input-trailing-button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></FormField>
            <FormField label="Confirm password"><div className="input-with-icon"><LockKeyhole size={17} /><TextInput name="confirmPassword" type="password" autoComplete="new-password" placeholder="Enter your password again" value={form.confirmPassword} onChange={update} minLength={8} required /></div></FormField>
            {error && <div className="form-alert" role="alert">{error}</div>}
            <Button type="submit" className="auth-submit" loading={loading}>Create account <ArrowRight size={17} /></Button>
          </form>
          <p className="terms-copy">By creating an account, you agree to use LedgerLoop responsibly. Keep your sign-in details private.</p>
        </div>
        <div className="auth-panel-footer"><span>© {new Date().getFullYear()} LedgerLoop</span><span>Made for the moments you share.</span></div>
      </section>
    </div>
  );
}
