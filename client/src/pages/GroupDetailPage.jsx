import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Plus,
  ReceiptText,
  UserPlus,
  UsersRound,
  Copy,
  Mail,
  RefreshCw,
  UserMinus,
  Link2,
  HandCoins,
  LogOut,
  History,
  Settings,
  Pencil,
  Trash2,
} from 'lucide-react';
import { fetchGroup, leaveGroup, updateGroup } from '../api/groups';
import {
  createGroupInvitation,
  removeGroupMember,
  createGroupJoinLink,
  revokeGroupJoinLink,
} from '../api/invitations';
import { fetchBalances, fetchExpenseDescriptionSuggestions, fetchExpenses, fetchSettlementSuggestions } from '../api/finance';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import Modal from '../components/Modal';
import { FormField, TextInput, SelectInput } from '../components/FormField';
import Avatar from '../components/Avatar';
import EmptyState from '../components/EmptyState';
import ExpenseFilters from '../components/ExpenseFilters';
import LoadingState from '../components/LoadingState';
import { formatDate, formatINRFromPaise, formatShortDate } from '../utils/money';
import { hasAppliedExpenseFilters } from '../utils/expenseFilters';

function getCurrentUserExpenseShare(expense, currentUserId) {
  const split = (expense.splits || []).find((item) =>
    String(item.memberId?._id || item.memberId) === String(currentUserId),
  );
  return Number.isSafeInteger(split?.amountPaise) ? split.amountPaise : null;
}

export default function GroupDetailPage() {
  const { groupId } = useParams();
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [group, setGroup] = useState(null);
  const [balances, setBalances] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [expenseFilters, setExpenseFilters] = useState({ q: '', paidBy: '', participant: '', category: '', status: '', dateFrom: '', dateTo: '', minAmount: '', maxAmount: '', minAmountPaise: '', maxAmountPaise: '', sort: 'newest' });
  const [expensePagination, setExpensePagination] = useState({ page: 1, limit: 25, total: 0, pages: 0, hasMore: false });
  const [expensesLoading, setExpensesLoading] = useState(false);
  const [expensesError, setExpensesError] = useState('');
  const expenseRequestRef = useRef(0);
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [inviteModalStep, setInviteModalStep] = useState('options');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteLink, setInviteLink] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteRecipientHasAccount, setInviteRecipientHasAccount] = useState(false);
  const [inviteEmailStatus, setInviteEmailStatus] = useState('unknown');
  const [joinLink, setJoinLink] = useState(null);
  const [joinUrl, setJoinUrl] = useState('');
  const [joinLinkLoading, setJoinLinkLoading] = useState(false);
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [ownershipSuccessorId, setOwnershipSuccessorId] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [savingGroupName, setSavingGroupName] = useState(false);
  const [leaveAction, setLeaveAction] = useState('leave');

  const loadGroup = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [groupResult, balancesResult, suggestionsResult] = await Promise.all([
        fetchGroup(groupId),
        fetchBalances(groupId),
        fetchSettlementSuggestions(groupId),
      ]);
      setGroup(groupResult);
      setBalances(balancesResult);
      setSuggestions(suggestionsResult.suggestions || []);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Unable to load this group.'));
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => { loadGroup(); }, [loadGroup]);

  const loadExpenses = useCallback(async (page = 1, append = false) => {
    const requestId = ++expenseRequestRef.current;
    setExpensesLoading(true);
    setExpensesError('');
    try {
      const result = await fetchExpenses(groupId, {
        page,
        limit: 25,
        q: expenseFilters.q,
        paidBy: expenseFilters.paidBy,
        participant: expenseFilters.participant,
        category: expenseFilters.category,
        status: expenseFilters.status,
        dateFrom: expenseFilters.dateFrom,
        dateTo: expenseFilters.dateTo,
        minAmountPaise: expenseFilters.minAmountPaise,
        maxAmountPaise: expenseFilters.maxAmountPaise,
        sort: expenseFilters.sort || 'newest',
      });
      if (requestId !== expenseRequestRef.current) return;
      setExpenses((current) => append ? [...current, ...(result.expenses || [])] : (result.expenses || []));
      setExpensePagination(result.pagination || { page, limit: 25, total: (result.expenses || []).length, pages: 1, hasMore: false });
    } catch (requestError) {
      if (requestId === expenseRequestRef.current) {
        setExpensesError(getApiErrorMessage(requestError, 'Unable to load group expenses.'));
      }
    } finally {
      if (requestId === expenseRequestRef.current) setExpensesLoading(false);
    }
  }, [groupId, expenseFilters]);

  const loadExpenseDescriptionSuggestions = useCallback(async (prefix) => {
    return fetchExpenseDescriptionSuggestions(groupId, { q: prefix });
  }, [groupId]);

  useEffect(() => { loadExpenses(1, false); }, [loadExpenses]);

  const memberMap = useMemo(() => {
    const map = new Map();
    (group?.members || []).forEach((member) => {
      const person = member.userId;
      const id = person?._id || person;
      map.set(String(id), person);
    });
    return map;
  }, [group]);

  const myBalance = balances.find((balance) => String(balance.memberId) === String(user?._id))?.balancePaise || 0;
  const ownerId = String(group?.createdBy?._id || group?.createdBy || '');
  const isOwner = ownerId === String(user?._id);
  const activeMembers = (group?.members || []).filter((member) => member.membershipStatus !== 'inactive');
  const filterMembers = (group?.members || []).map((member) => {
    const person = member.userId;
    const id = String(person?._id || person || '');
    return { id, name: person?.name || 'Member' };
  }).filter((member, index, all) => member.id && all.findIndex((item) => item.id === member.id) === index);
  const eligibleSuccessors = activeMembers.filter((member) => String(member.userId?._id || member.userId) !== String(user?._id));
  const canRevokeJoinLink = Boolean(joinLink) && (
    isOwner || String(joinLink.createdBy?._id || joinLink.createdBy) === String(user?._id)
  );

  async function handleCreateInvitation(event) {
    event.preventDefault();
    setInviting(true);
    try {
      const result = await createGroupInvitation(groupId, inviteEmail.trim());
      setInviteLink(result.inviteUrl);
      setInviteRecipientHasAccount(Boolean(result.recipientHasAccount));
      setInviteEmailStatus(result.delivery?.email || 'unknown');
      setInviteModalStep('email-result');
      toast(result.delivery?.email === 'sent'
        ? (result.recipientHasAccount
          ? `Invitation emailed to ${inviteEmail.trim()} and added to their LedgerLoop inbox.`
          : `Invitation email sent to ${inviteEmail.trim()}. It will also appear in their inbox after they register.`)
        : `Invitation created, but email delivery failed. Share the secure link below with ${inviteEmail.trim()}.`, result.delivery?.email === 'sent' ? 'success' : 'error');
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not create this invitation.'), 'error');
    } finally {
      setInviting(false);
    }
  }

  async function handleCopyInviteLink() {
    try {
      await navigator.clipboard.writeText(inviteLink);
      toast('Invitation link copied. Share it with the invited person.');
    } catch {
      toast('Clipboard access was blocked. Select and copy the invitation link manually.', 'error');
    }
  }

  async function handleCreateJoinLink() {
    setJoinLinkLoading(true);
    try {
      const result = await createGroupJoinLink(groupId);
      setJoinLink(result.joinLink);
      setJoinUrl(result.joinUrl);
      setInviteModalStep('join-link-result');
      toast('A group join link is ready. Anyone with this link can join until it expires or reaches its use limit.');
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not generate a group join link.'), 'error');
    } finally {
      setJoinLinkLoading(false);
    }
  }

  async function handleCopyJoinLink() {
    try {
      await navigator.clipboard.writeText(joinUrl);
      toast('Group join link copied.');
    } catch {
      toast('Clipboard access was blocked. Select and copy the link manually.', 'error');
    }
  }

  async function handleRevokeJoinLink() {
    if (!joinLink?._id) return;
    if (!window.confirm('Revoke this group join link? Anyone who has not joined yet will no longer be able to use it.')) return;
    setJoinLinkLoading(true);
    try {
      await revokeGroupJoinLink(groupId, joinLink._id);
      setJoinLink(null);
      setJoinUrl('');
      setInviteModalStep('options');
      toast('Group join link revoked.');
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not revoke the group join link.'), 'error');
    } finally {
      setJoinLinkLoading(false);
    }
  }

  async function handleRemoveMember(member) {
    const person = member.userId;
    const memberId = String(person?._id || person);
    const name = person?.name || 'this member';
    if (!window.confirm(`Remove ${name} from this group? Their historical expenses will remain, and removal is allowed only when their balance is zero.`)) return;
    try {
      await removeGroupMember(groupId, memberId);
      toast(`${name} was removed. Their financial history remains available to the group.`);
      await loadGroup();
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not remove this member.'), 'error');
    }
  }

  function openLeaveModal(action = 'leave') {
    setLeaveAction(action);
    setSettingsOpen(false);
    const firstSuccessor = eligibleSuccessors[0];
    setOwnershipSuccessorId(firstSuccessor ? String(firstSuccessor.userId?._id || firstSuccessor.userId) : '');
    setLeaveModalOpen(true);
  }

  async function handleLeaveGroup(event) {
    event.preventDefault();
    if (myBalance !== 0) return;
    if (isOwner && !ownershipSuccessorId) return;

    setLeaving(true);
    try {
      const payload = isOwner ? { transferOwnershipTo: ownershipSuccessorId } : {};
      await leaveGroup(groupId, payload);
      toast(leaveAction === 'remove'
        ? 'The group was removed from your profile. Other members retain the group and its history.'
        : isOwner
          ? 'You left the group and transferred ownership successfully.'
          : 'You left the group. Your historical expenses remain available to the group.');
      navigate('/groups', { replace: true });
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not leave this group.'), 'error');
      setLeaveModalOpen(false);
      await loadGroup();
    } finally {
      setLeaving(false);
    }
  }

  async function handleUpdateGroupName(event) {
    event.preventDefault();
    const nextName = groupNameDraft.trim();
    if (nextName.length < 2 || nextName.length > 80 || nextName === group.name) return;
    setSavingGroupName(true);
    try {
      const updated = await updateGroup(groupId, { name: nextName });
      setGroup(updated);
      setGroupNameDraft(updated.name);
      toast('Group name updated.');
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not update the group name.'), 'error');
    } finally {
      setSavingGroupName(false);
    }
  }

  function openSettings() {
    setGroupNameDraft(group.name || '');
    setSettingsOpen(true);
  }

  function openInviteModal() {
    setInviteEmail('');
    setInviteLink('');
    setInviteRecipientHasAccount(false);
    setInviteEmailStatus('unknown');
    setInviteModalStep('options');
    setInviteModalOpen(true);
  }

  function closeInviteModal() {
    setInviteModalOpen(false);
    setInviteModalStep('options');
    setInviteEmail('');
    setInviteLink('');
    setInviteRecipientHasAccount(false);
    setInviteEmailStatus('unknown');
  }

  function openEmailInvite() {
    setInviteEmail('');
    setInviteLink('');
    setInviteRecipientHasAccount(false);
    setInviteEmailStatus('unknown');
    setInviteModalStep('email');
  }

  function openShareableLink() {
    if (joinUrl) {
      setInviteModalStep('join-link-result');
      return;
    }
    handleCreateJoinLink();
  }

  function handleRegenerateJoinLink() {
    if (!window.confirm('Generate a new group join link? The previous active link will stop working immediately.')) return;
    handleCreateJoinLink();
  }


  if (loading) return <LoadingState label="Opening your group…" />;
  if (error && !group) return <div className="page-stack"><Link to="/groups" className="back-link"><ArrowLeft size={16} /> Back to groups</Link><div className="inline-alert">{error}</div></div>;
  if (!group) return null;

  return (
    <div className="page-stack group-detail-page">
      <div className="group-detail-topbar">
        <Link to="/groups" className="back-link"><ArrowLeft size={16} /> All groups</Link>
        <button
          type="button"
          className="group-settings-title-button"
          onClick={openSettings}
          aria-label="Open group settings"
          title="Group settings"
        >
          <Settings size={18} />
        </button>
      </div>
      <PageHeader
        eyebrow="GROUP WORKSPACE"
        title={group.name}
        description={`Created ${formatDate(group.createdAt)} · ${activeMembers.length} active members`}
        actions={(
          <div className="group-detail-action-grid">
            <Button className="group-action-settle" variant="secondary" onClick={() => navigate(`/groups/${groupId}/settlements`)}><HandCoins size={15} /> Settle Up</Button>
            <Button className="group-action-activity" variant="secondary" onClick={() => navigate(`/groups/${groupId}/activity`)}><History size={15} /> Activity</Button>
            <Button className="group-action-invite" variant="secondary" onClick={openInviteModal}><UserPlus size={15} /> Invite members</Button>
            <Button className="group-action-add" onClick={() => navigate(`/groups/${groupId}/expenses/new`)}><Plus size={17} /> Add expense</Button>
          </div>
        )}
      />
      {error && <div className="inline-alert" role="alert">{error}</div>}

      <section className="group-overview-card">
        <div className="group-overview-art"><div className="overview-art-ring ring-a" /><div className="overview-art-ring ring-b" /><div className="overview-art-center"><UsersRound size={29} /></div></div>
        <div className="group-overview-main">
          <span className="eyebrow">YOUR POSITION IN THIS GROUP</span>
          <strong className={`group-net-amount ${myBalance > 0 ? 'positive' : myBalance < 0 ? 'negative' : 'neutral'}`}>{myBalance > 0 ? '+' : myBalance < 0 ? '−' : ''}{formatINRFromPaise(Math.abs(myBalance))}</strong>
          <span className="group-net-label">{myBalance > 0 ? 'You are owed overall' : myBalance < 0 ? 'You owe overall' : 'You are all settled up'}</span>
        </div>
      </section>

      <section className="panel settlement-preview-panel">
        <div className="panel-heading"><div><span className="eyebrow">CLOSE THE LOOP</span><h2>Settlement suggestions</h2><p>Only payments involving you are shown, including amounts to pay or receive.</p></div><Link className="subtle-link" to={`/groups/${groupId}/settlements`}>View transactions <ArrowRight size={15} /></Link></div>
        {suggestions.length === 0 ? (
          <div className="settled-banner"><div className="settled-check">✓</div><div><strong>Nothing outstanding.</strong><span>You have no outstanding payments to make or receive in this group.</span></div></div>
        ) : (
          <div className="suggestion-list">
            {suggestions.slice(0, 4).map((suggestion, index) => {
              const from = memberMap.get(String(suggestion.fromMemberId));
              const to = memberMap.get(String(suggestion.toMemberId));
              return (
                <div className="suggestion-row" key={`${suggestion.fromMemberId}-${suggestion.toMemberId}-${index}`}>
                  <div className="suggestion-person"><Avatar name={from?.name || 'Member'} size="sm" /><strong>{from?.name || 'Member'}</strong></div>
                  <ArrowRight className="suggestion-arrow" size={17} />
                  <div className="suggestion-person"><Avatar name={to?.name || 'Member'} size="sm" /><strong>{to?.name || 'Member'}</strong></div>
                  <strong className="suggestion-amount">{formatINRFromPaise(suggestion.amountPaise)}</strong>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="group-detail-grid">
        <div className="panel group-expenses-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">THE PAPER TRAIL</span><h2>Expenses</h2><p>Every shared cost, clearly recorded.</p></div>
            <Button variant="secondary" size="sm" onClick={() => navigate(`/groups/${groupId}/expenses/new`)}><Plus size={15} /> Add</Button>
          </div>
          <ExpenseFilters
            members={filterMembers}
            value={expenseFilters}
            loading={expensesLoading}
            loadSuggestions={loadExpenseDescriptionSuggestions}
            onApply={setExpenseFilters}
            onClear={() => setExpenseFilters({ q: '', paidBy: '', participant: '', category: '', status: '', dateFrom: '', dateTo: '', minAmount: '', maxAmount: '', minAmountPaise: '', maxAmountPaise: '', sort: 'newest' })}
          />
          {expensesError && <div className="inline-alert" role="alert">{expensesError}</div>}
          {hasAppliedExpenseFilters(expenseFilters) && <p className="expense-list-summary">{expensesLoading ? 'Updating expense results…' : `Showing ${expenses.length} of ${expensePagination.total} matching expenses`}</p>}
          {expenses.length === 0 ? (
            expensesLoading ? <p className="direct-search-state">Loading matching expenses…</p> :
              <EmptyState icon={ReceiptText} title={expensePagination.total === 0 && !expenseFilters.q && !expenseFilters.category && !expenseFilters.status && !expenseFilters.paidBy && !expenseFilters.participant && !expenseFilters.dateFrom && !expenseFilters.dateTo && !expenseFilters.minAmountPaise && !expenseFilters.maxAmountPaise ? 'No expenses yet' : 'No matching expenses'} description={expensePagination.total === 0 && !expenseFilters.q && !expenseFilters.category && !expenseFilters.status && !expenseFilters.paidBy && !expenseFilters.participant && !expenseFilters.dateFrom && !expenseFilters.dateTo && !expenseFilters.minAmountPaise && !expenseFilters.maxAmountPaise ? 'Add the first expense and start splitting fairly.' : 'Try changing your search or clearing some filters.'} action={<Button onClick={() => navigate(`/groups/${groupId}/expenses/new`)}><Plus size={16} /> Add an expense</Button>} />
          ) : (
            <div className="group-expense-list">
              {expenses.map((expense) => {
                const mySharePaise = getCurrentUserExpenseShare(expense, user?._id);
                return (
                <Link
                  to={`/groups/${groupId}/expenses/${expense._id}`}
                  className="group-expense-row group-expense-row-link"
                  key={expense._id}
                  aria-label={`Open ${expense.description} expense details`}
                >
                  <div className="expense-kind-icon"><ReceiptText size={18} /></div>
                  <div className="expense-main"><strong>{expense.description}</strong><span>{expense.paidBy?.name || 'Member'} paid · {formatShortDate(expense.createdAt)}</span></div>
                  <div className="expense-meta">
                    <strong>{formatINRFromPaise(expense.totalPaise)}</strong>
                    <span style={{ maxWidth: 220, whiteSpace: 'normal', textAlign: 'right', lineHeight: 1.3 }}>
                      {expense.splitType} split · {mySharePaise === null
                        ? 'Not in split'
                        : `Your share ${formatINRFromPaise(mySharePaise)}`}
                    </span>
                  </div>
                  {expense.status === 'deleted' && <span className="status-pill status-muted">Deleted</span>}
                  {expense.status === 'reversed' && (
                    <span className={`status-pill ${expense.reversedByExpense ? 'status-corrected' : 'status-reversed'}`}>
                      {expense.reversedByExpense ? 'Corrected' : 'Reversed'}
                    </span>
                  )}
                  <ArrowRight className="group-expense-open-icon" size={15} />
                </Link>
                );
              })}
            </div>
          )}
          {expensePagination.hasMore && <div className="expense-load-more"><Button variant="secondary" size="sm" loading={expensesLoading} disabled={expensesLoading} onClick={() => loadExpenses(expensePagination.page + 1, true)}>Load more expenses</Button></div>}
        </div>



      </section>



      <Modal
        size="lg"
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="Group settings"
        description={`Manage ${group.name}, its members and your membership.`}
      >
        <div className="group-settings-content">
          <form className="group-settings-section group-name-settings-section" onSubmit={handleUpdateGroupName}>
              <div className="group-settings-section-heading">
                <div><strong>Group name</strong><span>Change the title shown to all group members.</span></div>
                <Pencil size={17} />
              </div>
              <FormField label="Group title" hint="2–80 characters">
                <TextInput value={groupNameDraft} onChange={(event) => setGroupNameDraft(event.target.value)} minLength={2} maxLength={80} required />
              </FormField>
              <div className="modal-actions"><Button type="submit" loading={savingGroupName} disabled={savingGroupName || groupNameDraft.trim() === group.name || groupNameDraft.trim().length < 2}>Save title</Button></div>
          </form>

          <section className="group-settings-section">
            <div className="group-settings-section-heading">
              <div><strong>Members · {activeMembers.length}</strong><span>People sharing this group and their current balances.</span></div>
              <UsersRound size={18} />
            </div>
            <div className="member-list group-settings-member-list">
              {activeMembers.map((member) => {
                const person = member.userId;
                const id = String(person?._id || person);
                const balance = balances.find((item) => String(item.memberId) === id)?.balancePaise || 0;
                return (
                  <div className="member-row" key={id}>
                    <Avatar name={person?.name || 'Member'} size="md" />
                    <div className="member-copy"><strong>{person?.name || 'Member'}</strong><span>{person?.email || ''}</span></div>
                    <div className="member-balance"><strong className={balance > 0 ? 'positive' : balance < 0 ? 'negative' : 'neutral'}>{balance > 0 ? '+' : balance < 0 ? '−' : ''}{formatINRFromPaise(Math.abs(balance))}</strong><span>{member.role === 'owner' ? 'Owner' : 'Member'}</span></div>
                    {isOwner && member.role !== 'owner' && <button className="member-remove-button" type="button" onClick={() => handleRemoveMember(member)} disabled={balance !== 0} title={balance !== 0 ? 'Settle this member’s balance before removal' : 'Remove member'} aria-label={`Remove ${person?.name || 'member'}`}><UserMinus size={15} /></button>}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="group-settings-section group-settings-danger-zone">
            <div className="group-settings-section-heading"><div><strong>Membership</strong><span>Leaving removes you from this group. Historical records remain for other members.</span></div><LogOut size={17} /></div>
            <div className="group-settings-danger-actions">
              <Button variant="danger" onClick={() => openLeaveModal('leave')}><LogOut size={15} /> Leave group</Button>
              <Button variant="danger" onClick={() => openLeaveModal('remove')}><Trash2 size={15} /> Remove from my groups</Button>
            </div>
            <p className="group-settings-note">Both actions require your group balance to be zero. If you are the owner, you must transfer ownership to another active member first. Removing this group affects only your membership; it does not delete the group for other members.</p>
          </section>
        </div>
      </Modal>

      <Modal
        size="lg"
        open={inviteModalOpen}
        onClose={closeInviteModal}
        title={inviteModalStep === 'options' ? 'Invite members' : inviteModalStep === 'email' ? 'Invite by email address' : inviteModalStep === 'email-result' ? 'Invitation created' : 'Shareable group join link'}
        description={inviteModalStep === 'options'
          ? `Choose how you want to add people to ${group.name}.`
          : inviteModalStep === 'email'
            ? 'Send an invitation to someone’s email address.'
            : inviteModalStep === 'email-result'
              ? 'Your email invitation is ready to share.'
              : 'Create and share a reusable link for this group.'}
      >
        {inviteModalStep === 'options' && (
          <div className="invite-choice-wrap">
            <button type="button" className="invite-choice-card" onClick={openShareableLink} disabled={joinLinkLoading}>
              <span className="invite-choice-icon"><Link2 size={21} /></span>
              <span className="invite-choice-copy">
                <strong>{joinLinkLoading ? 'Generating your group link…' : joinUrl ? 'View shareable group link' : 'Generate shareable group link'}</strong>
                <span>Any active group member can generate a link. Anyone with it can join after signing in or creating an account. Links expire after 7 days and have a usage limit. Generating a new link replaces the previous one.</span>
              </span>
              <span className="invite-choice-arrow"><ArrowRight size={17} /></span>
            </button>
            <button type="button" className="invite-choice-card" onClick={openEmailInvite}>
              <span className="invite-choice-icon"><Mail size={21} /></span>
              <span className="invite-choice-copy">
                <strong>Invite by email address</strong>
                <span>Send a personal invitation to an email address. Registered users also receive it in their LedgerLoop Invitations inbox.</span>
              </span>
              <span className="invite-choice-arrow"><ArrowRight size={17} /></span>
            </button>
            <p className="invite-choice-footnote">Only active group members can invite people or generate a shareable link.</p>
          </div>
        )}

        {inviteModalStep === 'email' && (
          <form className="modal-form" onSubmit={handleCreateInvitation}>
            <FormField label="Invitee email address">
              <TextInput type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="friend@example.com" required maxLength={254} autoFocus />
            </FormField>
            <div className="invitation-modal-note">This creates a pending invitation; it does not add the person to the group. Registered users will receive an email and see it in their Invitations inbox. New users can access it after registering with the same email address.</div>
            <div className="modal-actions">
              <Button variant="secondary" onClick={() => setInviteModalStep('options')} disabled={inviting}>Back</Button>
              <Button type="submit" loading={inviting}>Send invitation <ArrowRight size={16} /></Button>
            </div>
          </form>
        )}

        {inviteModalStep === 'email-result' && (
          <div className="invite-link-result">
            <div className="invite-link-success">
              <Mail size={18} />
              <div>
                <strong>{inviteRecipientHasAccount ? 'Invitation added to their inbox' : 'Invitation created'}</strong>
                <span>{inviteEmailStatus === 'failed'
                  ? `Email delivery failed. Share this secure invitation link directly with ${inviteEmail}.`
                  : inviteRecipientHasAccount
                    ? `${inviteEmail} can find this invitation in their LedgerLoop inbox and email.`
                    : `${inviteEmail} will receive an email and see the invitation in LedgerLoop after registering with the same address.`}</span>
              </div>
            </div>
            <label className="invite-link-label" htmlFor="generated-invite-link">Invitation link</label>
            <input id="generated-invite-link" className="invite-link-input" value={inviteLink} readOnly onFocus={(event) => event.target.select()} />
            <div className="invite-result-actions">
              <Button variant="secondary" onClick={() => setInviteModalStep('options')}>Back</Button>
              <Button variant="secondary" onClick={closeInviteModal}>Done</Button>
              <Button onClick={handleCopyInviteLink}><Copy size={15} /> Copy link</Button>
            </div>
          </div>
        )}

        {inviteModalStep === 'join-link-result' && (
          <div className="invite-link-result">
            <div className="invite-link-success">
              <Link2 size={18} />
              <div>
                <strong>Shareable group link ready</strong>
                <span>Anyone with this link can join the group after signing in or creating an account. The link expires after 7 days or when its usage limit is reached. Generating another link replaces this one.</span>
              </div>
            </div>
            <label className="invite-link-label" htmlFor="generated-group-join-link">Shareable group join link</label>
            <input id="generated-group-join-link" className="invite-link-input" value={joinUrl} readOnly onFocus={(event) => event.target.select()} />
            {joinLink && <small className="invite-link-metadata">Created {formatDate(joinLink.createdAt)} · {joinLink.usesCount}/{joinLink.maxUses} uses · Expires {formatDate(joinLink.expiresAt)}</small>}
            <div className="invite-result-actions">
              <Button variant="secondary" onClick={() => setInviteModalStep('options')}>Back</Button>
              <Button variant="secondary" onClick={handleRegenerateJoinLink} loading={joinLinkLoading}><RefreshCw size={14} /> New link</Button>
              {canRevokeJoinLink && <Button variant="secondary" onClick={handleRevokeJoinLink} loading={joinLinkLoading}>Revoke</Button>}
              <Button onClick={handleCopyJoinLink}><Copy size={15} /> Copy link</Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={leaveModalOpen}
        onClose={() => !leaving && setLeaveModalOpen(false)}
        title={leaveAction === 'remove' ? "Remove group from your profile?" : "Leave this group?"}
        description={leaveAction === 'remove' ? "This removes the group from your groups list by ending your membership. The group and its history remain available to other members." : "You can leave only after your group balance is fully settled. Your historical expenses and payments will remain in the group for the other members."}
      >
        <form className="modal-form" onSubmit={handleLeaveGroup}>
          {myBalance !== 0 ? (
            <div className="inline-alert" role="alert">
              {myBalance < 0
                ? `You still owe ${formatINRFromPaise(Math.abs(myBalance))} in this group.`
                : `The group still owes you ${formatINRFromPaise(myBalance)}.`}
              {' '}Settle this outstanding balance before leaving.
            </div>
          ) : (
            <div className="invitation-modal-note">Your group balance is settled. You can leave without changing the group’s historical records.</div>
          )}

          {isOwner && (
            eligibleSuccessors.length > 0 ? (
              <FormField label="Transfer ownership to" hint="The selected active member will become the new group owner.">
                <SelectInput value={ownershipSuccessorId} onChange={(event) => setOwnershipSuccessorId(event.target.value)} required>
                  {eligibleSuccessors.map((member) => {
                    const person = member.userId;
                    const id = String(person?._id || person);
                    return <option key={id} value={id}>{person?.name || 'Group member'}</option>;
                  })}
                </SelectInput>
              </FormField>
            ) : (
              <div className="inline-alert" role="alert">You are the only active member. Add another member before leaving so the group can have a new owner.</div>
            )
          )}

          <div className="modal-actions">
            <Button variant="secondary" onClick={() => setLeaveModalOpen(false)} disabled={leaving}>Cancel</Button>
            <Button type="submit" variant="danger" loading={leaving} disabled={myBalance !== 0 || (isOwner && !eligibleSuccessors.length) || (isOwner && !ownershipSuccessorId)}>
              {isOwner ? (leaveAction === 'remove' ? 'Transfer ownership & remove' : 'Transfer ownership & leave') : (leaveAction === 'remove' ? 'Remove from my groups' : 'Leave group')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
