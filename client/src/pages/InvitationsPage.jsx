import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, Clock3, MailOpen, UsersRound, X } from 'lucide-react';
import { acceptMyInvitation, declineMyInvitation, fetchMyInvitations } from '../api/invitations';
import { getApiErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import Avatar from '../components/Avatar';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import PageHeader from '../components/PageHeader';
import { formatDate } from '../utils/money';
import '../styles/invitations.css';

export default function InvitationsPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [invitations, setInvitations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionId, setActionId] = useState('');

  const loadInvitations = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setInvitations(await fetchMyInvitations());
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not load your invitations.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadInvitations(); }, [loadInvitations]);

  async function handleAccept(invitation) {
    setActionId(invitation._id);
    try {
      const result = await acceptMyInvitation(invitation._id);
      window.dispatchEvent(new Event('ledgerloop:invitations-updated'));
      toast(`You joined ${result.group.name}.`);
      navigate(`/groups/${result.group._id}`, { replace: true });
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not accept this invitation.'), 'error');
      await loadInvitations();
    } finally {
      setActionId('');
    }
  }

  async function handleDecline(invitation) {
    if (!window.confirm(`Decline the invitation to ${invitation.groupId?.name || 'this group'}?`)) return;
    setActionId(invitation._id);
    try {
      await declineMyInvitation(invitation._id);
      toast('Invitation declined.');
      window.dispatchEvent(new Event('ledgerloop:invitations-updated'));
      await loadInvitations();
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not decline this invitation.'), 'error');
    } finally {
      setActionId('');
    }
  }

  if (loading) return <LoadingState label="Checking your invitations…" />;

  return (
    <div className="page-stack invitations-page">
      <PageHeader
        eyebrow="YOUR INBOX"
        title="Invitations"
        description="Group invitations addressed to your LedgerLoop account appear here. Accept to join, or decline if it is not for you."
      />

      {error && <div className="inline-alert" role="alert">{error}</div>}

      {invitations.length === 0 ? (
        <section className="panel invitations-empty-panel">
          <EmptyState
            icon={MailOpen}
            title="You're all caught up"
            description="When someone invites your account to a group, the invitation will appear here."
            action={<Link className="text-link" to="/groups">Explore your groups <ArrowRight size={15} /></Link>}
          />
        </section>
      ) : (
        <section className="inbox-invitation-list" aria-label="Pending group invitations">
          {invitations.map((invitation) => {
            const group = invitation.groupId;
            const inviter = invitation.invitedBy;
            const busy = actionId === invitation._id;
            return (
              <article className="inbox-invitation-card panel" key={invitation._id}>
                <div className="inbox-invitation-icon"><UsersRound size={21} /></div>
                <div className="inbox-invitation-main">
                  <div className="inbox-invitation-topline">
                    <span className="eyebrow">GROUP INVITATION</span>
                    <span className="status-pill status-active">Pending</span>
                  </div>
                  <h2>{group?.name || 'A LedgerLoop group'}</h2>
                  <p><strong>{inviter?.name || 'A group member'}</strong> invited you to join this group.</p>
                  <div className="inbox-invitation-meta">
                    <span><Avatar name={inviter?.name || 'Member'} size="sm" /> {inviter?.name || 'Group member'}</span>
                    <span><Clock3 size={13} /> Expires {formatDate(invitation.expiresAt)}</span>
                  </div>
                </div>
                <div className="inbox-invitation-actions">
                  <Button onClick={() => handleAccept(invitation)} loading={busy}><Check size={15} /> Accept</Button>
                  <Button variant="secondary" onClick={() => handleDecline(invitation)} disabled={busy}><X size={15} /> Decline</Button>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
