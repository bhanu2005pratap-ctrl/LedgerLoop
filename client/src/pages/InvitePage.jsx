import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock3, Link2, LockKeyhole, UsersRound, XCircle } from 'lucide-react';
import { acceptInvitation, declineInvitation, previewInvitation } from '../api/invitations';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import Button from '../components/Button';
import LoadingState from '../components/LoadingState';

export default function InvitePage() {
  const { token } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isAuthenticated, loading: authLoading, logout } = useAuth();
  const { toast } = useToast();
  const [invitation, setInvitation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState('');
  const [error, setError] = useState('');

  const loadInvitation = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setInvitation(await previewInvitation(token));
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'This invitation link could not be opened.'));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { loadInvitation(); }, [loadInvitation]);

  async function handleAccept() {
    setAction('accept');
    setError('');
    try {
      const result = await acceptInvitation(token);
      toast(`You joined ${result.group.name}.`);
      navigate(`/groups/${result.group._id}`, { replace: true });
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not accept this invitation.'));
    } finally {
      setAction('');
    }
  }

  function handleSwitchAccount() {
    logout();
    navigate('/login', { state: { from: location }, replace: true });
  }

  async function handleDecline() {
    if (!window.confirm('Decline this invitation? The link will no longer be usable.')) return;
    setAction('decline');
    setError('');
    try {
      await declineInvitation(token);
      toast('Invitation declined.');
      await loadInvitation();
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not decline this invitation.'));
    } finally {
      setAction('');
    }
  }

  if (authLoading || loading) return <LoadingState label="Opening invitation…" />;

  const status = invitation?.status;
  const valid = status === 'pending';

  return (
    <main className="invite-page-shell">
      <section className="invite-page-card">
        <Link to="/dashboard" className="invite-brand"><span className="invite-brand-mark">ll</span><span>ledger<strong>loop</strong></span></Link>
        <div className="invite-page-icon"><UsersRound size={23} /></div>
        <span className="eyebrow">GROUP INVITATION</span>
        {error && <div className="invite-page-alert" role="alert">{error}</div>}
        {invitation?.group ? (
          <>
            <h1>You're invited to join {invitation.group.name}</h1>
            <p className="invite-page-description">{invitation.invitedBy?.name || 'A LedgerLoop member'} invited you to share expenses in this group.</p>
            <div className="invite-page-detail">
              <div><span>Invited email</span><strong>{invitation.email}</strong></div>
              <div><span>Invitation expires</span><strong>{new Date(invitation.expiresAt).toLocaleString()}</strong></div>
            </div>
            {valid && !isAuthenticated && (
              <div className="invite-auth-prompt">
                <LockKeyhole size={17} />
                <div><strong>Sign in or create an account</strong><span>Use the email address this invitation was created for. You'll return here afterward.</span></div>
              </div>
            )}
            {valid && isAuthenticated && (
              <div className="invite-auth-prompt">
                <CheckCircle2 size={17} />
                <div><strong>Signed in as {user?.email}</strong><span>The backend will verify that this account matches the invited email.</span></div>
              </div>
            )}
            {!valid && (
              <div className={`invite-status-note invite-status-${status || 'unknown'}`}>
                {status === 'accepted' ? <CheckCircle2 size={18} /> : status === 'declined' || status === 'revoked' ? <XCircle size={18} /> : <Clock3 size={18} />}
                <span>{status === 'accepted' ? 'This invitation has already been accepted.' : status === 'declined' ? 'This invitation was declined.' : status === 'revoked' ? 'This invitation was revoked by the group.' : 'This invitation has expired. Ask a group member for a new link.'}</span>
              </div>
            )}
            <div className="invite-page-actions">
              {valid && !isAuthenticated && <>
                <Button onClick={() => navigate('/login', { state: { from: location } })}>Sign in <ArrowRight size={16} /></Button>
                <Link className="invite-register-link" to="/register" state={{ from: location }}>Create a new account</Link>
              </>}
              {valid && isAuthenticated && <>
                <Button onClick={handleAccept} loading={action === 'accept'} disabled={Boolean(action)}>Accept invitation <ArrowRight size={16} /></Button>
                <Button variant="secondary" onClick={handleDecline} loading={action === 'decline'} disabled={Boolean(action)}>Decline</Button>
                <button type="button" className="invite-register-link invite-switch-account" onClick={handleSwitchAccount}>Use a different account</button>
              </>}
              {!valid && <Link className="invite-register-link" to="/groups">Go to my groups</Link>}
            </div>
          </>
        ) : (
          <>
            <h1>Invitation unavailable</h1>
            <p className="invite-page-description">{error || 'This link may have expired, been revoked, or already been replaced.'}</p>
            <Link className="invite-register-link" to="/login">Return to LedgerLoop</Link>
          </>
        )}
        <div className="invite-page-footer"><Link2 size={14} /> Secure invitation links expire after 7 days.</div>
      </section>
    </main>
  );
}
