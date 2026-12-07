import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, HandCoins, Info, RefreshCw } from 'lucide-react';
import { fetchGroup } from '../api/groups';
import { createSettlement, fetchSettlementSuggestions, fetchSettlements } from '../api/finance';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import Avatar from '../components/Avatar';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import { formatDate, formatINRFromPaise } from '../utils/money';

function idOf(value) {
  return String(value?._id || value || '');
}

export default function SettlementsPage() {
  const { groupId } = useParams();
  const { user } = useAuth();
  const { toast } = useToast();
  const [group, setGroup] = useState(null);
  const [paymentsToMake, setPaymentsToMake] = useState([]);
  const [settlements, setSettlements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [groupResult, suggestionsResult, settlementsResult] = await Promise.all([
        fetchGroup(groupId),
        fetchSettlementSuggestions(groupId),
        fetchSettlements(groupId),
      ]);
      setGroup(groupResult);
      // API intentionally returns only transfers for this user in paymentsToMake.
      // Incoming receivables never appear in the Settle Up view.
      setPaymentsToMake(suggestionsResult.paymentsToMake || []);
      setSettlements(settlementsResult || []);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Unable to load your payments.'));
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => { load(); }, [load]);

  const people = useMemo(() => {
    const map = new Map();
    (group?.members || []).forEach((member) => map.set(idOf(member.userId), member.userId));
    return map;
  }, [group]);

  const totalToPayPaise = paymentsToMake.reduce(
    (total, item) => total + Number(item.amountPaise || 0),
    0,
  );

  async function handleRecord(suggestion) {
    const from = people.get(String(suggestion.fromMemberId));
    const to = people.get(String(suggestion.toMemberId));
    if (String(suggestion.fromMemberId) !== String(user?._id)) return;

    const confirmed = window.confirm(
      `Record a payment of ${formatINRFromPaise(suggestion.amountPaise)} to ${to?.name || 'this group member'}?\n\nThis records a payment confirmation in LedgerLoop. It does not transfer money.`,
    );
    if (!confirmed) return;

    const actionId = `${suggestion.fromMemberId}-${suggestion.toMemberId}`;
    setBusyId(actionId);
    try {
      await createSettlement(groupId, {
        toMemberId: suggestion.toMemberId,
        amountPaise: suggestion.amountPaise,
      });
      toast(`Payment recorded. ${from?.name || 'You'} paid ${to?.name || 'the member'}.`);
      await load();
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not record this payment.'), 'error');
      await load();
    } finally {
      setBusyId('');
    }
  }

  if (loading) return <LoadingState label="Checking the payments you need to make…" />;
  if (!group) return <div className="page-stack"><Link to={`/groups/${groupId}`} className="back-link"><ArrowLeft size={16} /> Back to group</Link><div className="inline-alert">{error || 'Group not found.'}</div></div>;

  return (
    <div className="page-stack">
      <Link to={`/groups/${groupId}`} className="back-link"><ArrowLeft size={16} /> Back to {group.name}</Link>
      <PageHeader eyebrow="CLOSE THE LOOP" title="Settle Up" description={`Payments you need to make in ${group.name}.`} actions={<Button variant="secondary" onClick={load}><RefreshCw size={15} /> Refresh</Button>} />
      {error && <div className="inline-alert" role="alert">{error}</div>}

      <div className="settlement-info-banner"><Info size={17} /><p><strong>Total you need to pay: {formatINRFromPaise(totalToPayPaise)}.</strong> Only outgoing payments assigned to you appear here. Incoming amounts are intentionally excluded. Complete the actual transfer through your preferred payment app, then record it here. LedgerLoop records the payment; it doesn't move money.</p></div>

      <section className="panel settlement-actions-panel">
        <div className="panel-heading"><div><span className="eyebrow">YOUR OUTGOING PAYMENTS</span><h2>Payments to make</h2><p>Only the members you need to pay are listed below.</p></div><span className="panel-icon"><HandCoins size={18} /></span></div>
        {paymentsToMake.length === 0 ? (
          <EmptyState icon={CheckCircle2} title="Nothing to pay right now" description="You don't have any outstanding payments to make in this group." />
        ) : (
          <div className="settlement-suggestion-cards">
            {paymentsToMake.map((suggestion, index) => {
              const from = people.get(String(suggestion.fromMemberId));
              const to = people.get(String(suggestion.toMemberId));
              const actionId = `${suggestion.fromMemberId}-${suggestion.toMemberId}`;
              return (
                <article className="settlement-card settlement-card-mine" key={`${actionId}-${index}`}>
                  <div className="settlement-card-top"><span className="settlement-card-label">YOUR PAYMENT</span><span className="settlement-card-amount">{formatINRFromPaise(suggestion.amountPaise)}</span></div>
                  <div className="settlement-flow">
                    <div className="settlement-flow-person"><Avatar name={from?.name || 'You'} size="md" /><div><strong>You</strong><span>Paying</span></div></div>
                    <div className="settlement-flow-arrow"><ArrowRight size={19} /></div>
                    <div className="settlement-flow-person"><Avatar name={to?.name || 'Member'} size="md" /><div><strong>{to?.name || 'Member'}</strong><span>Receives</span></div></div>
                  </div>
                  <Button className="settlement-record-button" loading={busyId === actionId} onClick={() => handleRecord(suggestion)}>Record payment <CheckCircle2 size={16} /></Button>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel recent-panel">
        <div className="panel-heading"><div><span className="eyebrow">GROUP TRANSACTION RECORD</span><h2>Full payment history</h2><p>Every settlement recorded by a group member, including who paid whom and when.</p></div><span className="panel-icon"><Clock3 size={18} /></span></div>
        {settlements.length === 0 ? (
          <EmptyState icon={Clock3} title="No settlement transactions yet" description="Payments recorded by any group member will appear here." />
        ) : (
          <div className="settlement-history-list">
            {settlements.map((settlement) => (
              <div className="settlement-history-row" key={settlement._id}>
                <div className="settlement-history-icon"><CheckCircle2 size={18} /></div>
                <div className="settlement-history-copy"><strong>{settlement.fromMemberId?.name || 'Member'} paid {settlement.toMemberId?.name || 'member'}</strong><span>Recorded {formatDate(settlement.createdAt)}</span></div>
                <strong className="settlement-history-amount">{formatINRFromPaise(settlement.amountPaise)}</strong>
                <span className="status-pill status-active">Recorded</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
