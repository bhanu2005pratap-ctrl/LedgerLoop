import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Plus, UsersRound, WalletCards } from 'lucide-react';
import { createGroup, fetchGroups } from '../api/groups';
import { fetchBalances } from '../api/finance';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import Modal from '../components/Modal';
import { FormField, TextInput } from '../components/FormField';
import Avatar from '../components/Avatar';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import { formatINRFromPaise, formatDate } from '../utils/money';

export default function GroupsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [creating, setCreating] = useState(false);

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await fetchGroups();
      const enriched = await Promise.all(result.map(async (group) => {
        try {
          const balances = await fetchBalances(group._id);
          const myBalancePaise = balances.find((balance) => String(balance.memberId) === String(user?._id))?.balancePaise || 0;
          return { ...group, myBalancePaise };
        } catch {
          return { ...group, myBalancePaise: null };
        }
      }));
      setGroups(enriched);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Unable to load your groups.'));
    } finally {
      setLoading(false);
    }
  }, [user?._id]);

  useEffect(() => { loadGroups(); }, [loadGroups]);

  async function handleCreate(event) {
    event.preventDefault();
    if (groupName.trim().length < 2) return;
    setCreating(true);
    try {
      const group = await createGroup({ name: groupName.trim() });
      toast('Your new group has been created.');
      setModalOpen(false);
      setGroupName('');
      await loadGroups();
      navigate(`/groups/${group._id}`);
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not create the group.'), 'error');
    } finally {
      setCreating(false);
    }
  }

  if (loading) return <LoadingState label="Loading your groups…" />;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="YOUR SHARED SPACES"
        title="My groups"
        description="All the people and plans you share expenses with."
        actions={<Button onClick={() => setModalOpen(true)}><Plus size={17} /> Create group</Button>}
      />
      {error && <div className="inline-alert" role="alert">{error}</div>}
      <div className="groups-overview-strip">
        <div><span className="overview-icon"><UsersRound size={18} /></span><div><strong>{groups.length}</strong><span>Active groups</span></div></div>
        <div className="strip-divider" />
        <div><span className="overview-icon overview-icon-blue"><WalletCards size={18} /></span><div><strong>{groups.reduce((sum, group) => sum + (group.members?.filter((member) => member.membershipStatus !== 'inactive').length || 0), 0)}</strong><span>Total memberships</span></div></div>
        <span className="overview-helper">Every group has its own balances and activity.</span>
      </div>

      {groups.length === 0 ? (
        <div className="panel panel-empty-groups">
          <EmptyState icon={UsersRound} title="Start with your people" description="Create a group for your next trip, shared home, dinner plans or anything you split together." action={<Button onClick={() => setModalOpen(true)}><Plus size={16} /> Create your first group</Button>} />
        </div>
      ) : (
        <div className="groups-grid">
          {groups.map((group, index) => (
            <Link className="group-card" to={`/groups/${group._id}`} key={group._id}>
              <div className={`group-card-art group-art-${index % 4}`}><div className="group-art-symbol"><UsersRound size={23} /></div><span className="group-card-count">{group.members?.filter((member) => member.membershipStatus !== 'inactive').length || 0} members</span></div>
              <div className="group-card-body">
                <div className="group-card-heading"><h3>{group.name}</h3><span className="group-card-arrow"><ArrowRight size={17} /></span></div>
                <p>Created {formatDate(group.createdAt)}</p>
                <div className="group-card-members">
                  <div className="avatar-stack">
                    {(group.members || []).filter((member) => member.membershipStatus !== 'inactive').slice(0, 4).map((member) => <Avatar key={member.userId?._id || member.userId} name={member.userId?.name || 'Member'} size="xs" className="avatar-stack-item" />)}
                    {(group.members?.filter((member) => member.membershipStatus !== 'inactive').length || 0) > 4 && <span className="avatar-more">+{group.members.filter((member) => member.membershipStatus !== 'inactive').length - 4}</span>}
                  </div>
                  <span>{String(group.createdBy?._id || group.createdBy) === String(user?._id) ? 'You own this group' : 'Shared with you'}</span>
                </div>
                <div className="group-card-balance">
                  <span>Your net balance</span>
                  {group.myBalancePaise === null ? <strong className="neutral">Unavailable</strong> : <strong className={group.myBalancePaise > 0 ? 'positive' : group.myBalancePaise < 0 ? 'negative' : 'neutral'}>{group.myBalancePaise > 0 ? '+' : group.myBalancePaise < 0 ? '−' : ''}{formatINRFromPaise(Math.abs(group.myBalancePaise))}</strong>}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Create a group" description="Give your shared space a name. You can add members next.">
        <form className="modal-form" onSubmit={handleCreate}>
          <FormField label="Group name" hint="For example, Goa getaway or Apartment 4B.">
            <TextInput value={groupName} onChange={(event) => setGroupName(event.target.value)} placeholder="Name your group" minLength={2} maxLength={80} autoFocus required />
          </FormField>
          <div className="modal-actions"><Button variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button><Button type="submit" loading={creating}>Create group <ArrowRight size={16} /></Button></div>
        </form>
      </Modal>
    </div>
  );
}
