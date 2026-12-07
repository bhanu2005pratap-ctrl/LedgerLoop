import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import Button from '../components/Button';
import { FormField, TextInput } from '../components/FormField';
import { resendVerificationRequest } from '../api/auth';
import { getApiErrorMessage } from '../api/client';
import '../styles/email-verification.css';

export default function VerificationPendingPage() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const [email, setEmail] = useState(searchParams.get('email') || '');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [debugUrl, setDebugUrl] = useState(location.state?.debugVerificationUrl || '');

  const returnToPath = location.state?.returnToPath || '/dashboard';
  const initialEmailSent = location.state?.emailSent;
  const debugVerificationUrl = location.state?.debugVerificationUrl;

  async function handleResend(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    if (!email.trim()) {
      setError('Enter the email address you registered with.');
      return;
    }

    setSending(true);
    try {
      const result = await resendVerificationRequest({
        email: email.trim(),
        returnToPath,
      });
      setSent(true);
      setMessage(result.message || 'If an unverified account exists, a verification email will be sent.');
      setDebugUrl(result.data?.debugVerificationUrl || '');
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not request a new verification email.'));
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="email-verification-shell">
      <section className="email-verification-card">
        <Link to="/login" className="email-verification-brand">
          <span className="email-brand-mark">ll</span>
          <span>ledger<strong>loop</strong></span>
        </Link>
        <div className="email-verification-icon"><Mail size={24} /></div>
        <span className="eyebrow">ONE LAST STEP</span>
        <h1>Check your inbox</h1>
        <p className="email-verification-description">
          {initialEmailSent === false
            ? 'Your account was created, but the server could not send the verification email. Check the SMTP setup or request a fresh email below.'
            : 'We need to confirm that this email address belongs to you before you can use LedgerLoop.'}
        </p>

        {email && <div className="verification-email-address"><Mail size={16} /><strong>{email}</strong></div>}

        {sent && (
          <div className="verification-success-message" role="status">
            <CheckCircle2 size={17} />
            <span>{message || 'Request received. Check your inbox if an unverified account exists for this address.'}</span>
          </div>
        )}
        {error && <div className="form-alert" role="alert">{error}</div>}

        <form className="verification-resend-form" onSubmit={handleResend}>
          <FormField label="Email address" hint="Use the same address you registered with.">
            <div className="input-with-icon"><Mail size={17} /><TextInput type="email" autoComplete="email" value={email} onChange={(event) => { setEmail(event.target.value); setSent(false); setError(''); }} placeholder="you@example.com" maxLength={254} required /></div>
          </FormField>
          <Button type="submit" className="email-verification-submit" loading={sending}>
            <RefreshCw size={16} /> Resend verification email
          </Button>
        </form>

        {(debugUrl || debugVerificationUrl) && import.meta.env.DEV && (
          <div className="verification-dev-link">
            <strong>Development-only verification link</strong>
            <a href={debugUrl || debugVerificationUrl}>Open verification link</a>
            <small>This link is only returned when EMAIL_DEV_SHOW_LINK=true outside production.</small>
          </div>
        )}

        <div className="email-verification-note"><ShieldCheck size={16} /><span>Verification links expire after 30 minutes and can only be used once.</span></div>
        <div className="email-verification-footer">
          <Link to="/login">Back to sign in <ArrowRight size={14} /></Link>
          <span>Check your spam folder if the email does not arrive.</span>
        </div>
      </section>
    </main>
  );
}
