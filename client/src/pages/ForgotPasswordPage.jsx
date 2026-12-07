import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, KeyRound, Mail } from 'lucide-react';
import Button from '../components/Button';
import { FormField, TextInput } from '../components/FormField';
import { forgotPasswordRequest } from '../api/auth';
import { getApiErrorMessage } from '../api/client';
import '../styles/email-verification.css';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event) {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      await forgotPasswordRequest({ email: email.trim() });
      // The API intentionally gives the same response for known and unknown
      // addresses to prevent account enumeration.
      setSubmitted(true);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'We could not process that request. Please try again.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="email-verification-shell">
      <section className="email-verification-card password-reset-card">
        <Link to="/login" className="email-verification-brand">
          <span className="email-brand-mark">ll</span>
          <span>ledger<strong>loop</strong></span>
        </Link>
        <div className="email-verification-icon"><KeyRound size={24} /></div>
        <span className="eyebrow">ACCOUNT RECOVERY</span>
        <h1>Forgot your password?</h1>
        {!submitted ? (
          <>
            <p className="email-verification-description">Enter the email address associated with your LedgerLoop account. If it is verified, we'll send you a secure reset link.</p>
            <form className="verification-resend-form" onSubmit={handleSubmit}>
              <FormField label="Email address">
                <div className="input-with-icon"><Mail size={17} /><TextInput type="email" name="email" autoComplete="email" value={email} onChange={(event) => { setEmail(event.target.value); setError(''); }} placeholder="you@example.com" maxLength={254} required /></div>
              </FormField>
              {error && <div className="form-alert" role="alert">{error}</div>}
              <Button type="submit" className="email-verification-submit" loading={loading}>Send reset link <ArrowRight size={16} /></Button>
            </form>
          </>
        ) : (
          <>
            <div className="verification-success-message" role="status"><CheckCircle2 size={18} /><span>If a verified LedgerLoop account exists for <strong>{email}</strong>, a password reset link has been sent. Check your inbox and spam folder.</span></div>
            <p className="email-verification-description">The link expires in 30 minutes and can only be used once. You can request another link after the resend cooldown.</p>
            <Button type="button" variant="secondary" className="email-verification-submit" onClick={() => setSubmitted(false)}>Try another email</Button>
          </>
        )}
        <div className="email-verification-footer"><Link to="/login"><ArrowLeft size={14} /> Back to sign in</Link><span>Never share your reset link.</span></div>
      </section>
    </main>
  );
}
