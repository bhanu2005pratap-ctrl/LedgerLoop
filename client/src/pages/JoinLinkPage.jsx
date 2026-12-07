import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock3, Link2, LockKeyhole, UsersRound } from 'lucide-react';
import { acceptGroupJoinLink, previewGroupJoinLink } from '../api/invitations';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import Button from '../components/Button';
import LoadingState from '../components/LoadingState';
import '../styles/invitations.css';

export default function JoinLinkPage() {
  const { token } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { isAuthenticated, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const [joinLink, setJoinLink] = useState(null);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState('');
  const autoJoinAttemptedToken = useRef(null);

  const loadPreview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setJoinLink(await previewGroupJoinLink(token));
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'This group join link could not be opened.'));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { loadPreview(); }, [loadPreview]);

  const finishJoin = useCallback(async () => {
    setJoining(true);
    setError('');
    try {
      const result = await acceptGroupJoinLink(token);
      toast(result.alreadyMember ? `You're already a member of ${result.group.name}.` : `You joined ${result.group.name}.`);
      navigate(`/groups/${result.group._id}`, { replace: true });
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not join this group.'));
      setJoining(false);
    }
  }, [navigate, token, toast]);

  // Opening a valid member-generated join link is the user's intent to join.
  // Once authentication completes, accept it automatically for both existing
  // accounts and accounts that have just registered. The backend acceptance
  // endpoint is a POST, so merely previewing the link never changes membership.
  useEffect(() => {
    if (!authLoading && !loading && isAuthenticated && joinLink?.status === 'active'
      && autoJoinAttemptedToken.current !== token) {
      autoJoinAttemptedToken.current = token;
      finishJoin();
    }
  }, [authLoading, loading, isAuthenticated, joinLink, token, finishJoin]);

  if (authLoading || loading) return <LoadingState label="Opening group invitation…" />;

  const valid = joinLink?.status === 'active';
  const signingUp = !isAuthenticated;
  const autoJoining = isAuthenticated && joining;

  return (
    <main className="invite-page-shell">
      <section className="invite-page-card">
        <Link to="/dashboard" className="invite-brand"><span className="invite-brand-mark">ll</span><span>ledger<strong>loop</strong></span></Link>
        <div className="invite-page-icon"><UsersRound size={23} /></div>
        <span className="eyebrow">GROUP JOIN LINK</span>
        {error && <div className="invite-page-alert" role="alert">{error}</div>}
        {joinLink?.group ? (
          <>
            <h1>Join {joinLink.group.name}</h1>
            <p className="invite-page-description">You have a group invitation. Join to view shared expenses, balances and settlement suggestions.</p>
            <div className="invite-page-detail">
              <div><span>Created by</span><strong>{joinLink.createdBy?.name || 'Group member'}</strong></div>
              <div><span>Link expires</span><strong>{new Date(joinLink.expiresAt).toLocaleString()}</strong></div>
              <div><span>Available uses</span><strong>{Math.max(0, joinLink.maxUses - joinLink.usesCount)}</strong></div>
            </div>
            {!valid && (
              <div className="invite-status-note invite-status-expired">
                <Clock3 size={18} />
                <span>{joinLink.status === 'revoked' ? 'This join link was revoked by its creator or the group owner.' : joinLink.status === 'exhausted' ? 'This join link has reached its usage limit.' : 'This join link has expired. Ask an active group member for a fresh link.'}</span>
              </div>
            )}
            {valid && signingUp && (
              <div className="invite-auth-prompt">
                <LockKeyhole size={17} />
                <div><strong>Sign in or create an account</strong><span>After authentication, you'll be added to this group automatically.</span></div>
              </div>
            )}
            {valid && isAuthenticated && !joining && !error && (
              <div className="invite-auth-prompt">
                <CheckCircle2 size={17} />
                <div><strong>You're signed in</strong><span>Adding your account to {joinLink.group.name}…</span></div>
              </div>
            )}
            {valid && autoJoining && (
              <div className="invite-auth-prompt"><Clock3 size={17} /><div><strong>Finishing your sign-up</strong><span>Adding your new account to {joinLink.group.name}…</span></div></div>
            )}
            <div className="invite-page-actions">
              {valid && signingUp && <>
                <Button onClick={() => navigate('/login', { state: { from: location } })}>Sign in <ArrowRight size={16} /></Button>
                <Link className="invite-register-link" to="/register" state={{ from: location, autoJoinAfterRegistration: true }}>Create account and join</Link>
              </>}
              {valid && isAuthenticated && error && !joining && (
                <Button onClick={() => { autoJoinAttemptedToken.current = null; finishJoin(); }} loading={joining}>Try joining again <ArrowRight size={16} /></Button>
              )}
              {!valid && <Link className="invite-register-link" to="/groups">Go to my groups</Link>}
            </div>
          </>
        ) : (
          <>
            <h1>Join link unavailable</h1>
            <p className="invite-page-description">{error || 'This link may have expired, been revoked or reached its usage limit.'}</p>
            <Link className="invite-register-link" to={isAuthenticated ? '/groups' : '/login'}>Return to LedgerLoop</Link>
          </>
        )}
        <div className="invite-page-footer"><Link2 size={14} /> Group join links can be generated by any active member, expire after 7 days and can be revoked by their creator or the group owner.</div>
      </section>
    </main>
  );
}
