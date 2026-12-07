import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Clock3, HandCoins, Plus, RefreshCw, Trash2, Undo2, UsersRound } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { createDirectSettlement, deleteDirectExpense, fetchDirectExpenseDescriptionSuggestions, fetchDirectLedger, fetchDirectLedgerExpenses, fetchDirectPerson, fetchDirectPersonExpenses, reverseDirectExpense } from '../api/directExpenses';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import Avatar from '../components/Avatar';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import ExpenseFilters from '../components/ExpenseFilters';
import PageHeader from '../components/PageHeader';
import { formatDate, formatINRFromPaise, parseRupeesToPaise } from '../utils/money';
import { getExpenseCategoryLabel } from '../utils/expenseCategories';
import { hasAppliedExpenseFilters } from '../utils/expenseFilters';
import './DirectExpensesPage.css';

function idOf(value) { return String(value?._id || value || ''); }
function statusBadge(expense) {
  if (expense.status === 'deleted') return { label: 'Deleted', tone: 'status-muted' };
  if (expense.status === 'reversed') {
    return expense.reversedByExpense
      ? { label: 'Corrected', tone: 'status-corrected' }
      : { label: 'Reversed', tone: 'status-reversed' };
  }
  return null;
}

export default function DirectPersonPage() {
  const { otherUserId, ledgerSlug } = useParams();
  const { user } = useAuth();
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [expenses, setExpenses] = useState([]);
  const [expenseFilters, setExpenseFilters] = useState({ q: '', paidBy: '', participant: '', category: '', status: '', dateFrom: '', dateTo: '', minAmount: '', maxAmount: '', minAmountPaise: '', maxAmountPaise: '', sort: 'newest' });
  const [expensePagination, setExpensePagination] = useState({ page: 1, limit: 25, total: 0, pages: 0, hasMore: false });
  const [expensesLoading, setExpensesLoading] = useState(false);
  const [expensesError, setExpensesError] = useState('');
  const expenseRequestRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentTarget, setPaymentTarget] = useState('');
  const [paymentError, setPaymentError] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [busyExpenseId, setBusyExpenseId] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = ledgerSlug
        ? await fetchDirectLedger(ledgerSlug, { includeExpenses: 'false' })
        : await fetchDirectPerson(otherUserId, { includeExpenses: 'false' });
      setData(result);
      const ownSuggestion = (result.suggestedSettlements || []).find((item) => String(item.fromMemberId) === String(user?._id));
      setPaymentTarget(ownSuggestion ? String(ownSuggestion.toMemberId) : '');
      setPaymentAmount(ownSuggestion ? (Number(ownSuggestion.amountPaise) / 100).toFixed(2) : '');
    } catch (requestError) {
      setData(null); setError(getApiErrorMessage(requestError, 'Unable to load this non-group ledger.'));
    } finally { setLoading(false); }
  }, [ledgerSlug, otherUserId, user?._id]);

  useEffect(() => { load(); }, [load]);

  const loadExpenses = useCallback(async (page = 1, append = false) => {
    const requestId = ++expenseRequestRef.current;
    setExpensesLoading(true);
    setExpensesError('');
    const params = {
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
    };
    try {
      const result = ledgerSlug
        ? await fetchDirectLedgerExpenses(ledgerSlug, params)
        : await fetchDirectPersonExpenses(otherUserId, params);
      if (requestId !== expenseRequestRef.current) return;
      setExpenses((current) => append ? [...current, ...(result.expenses || [])] : (result.expenses || []));
      setExpensePagination(result.pagination || { page, limit: 25, total: (result.expenses || []).length, pages: 1, hasMore: false });
    } catch (requestError) {
      if (requestId === expenseRequestRef.current) {
        setExpensesError(getApiErrorMessage(requestError, 'Unable to load non-group expenses.'));
      }
    } finally {
      if (requestId === expenseRequestRef.current) setExpensesLoading(false);
    }
  }, [ledgerSlug, otherUserId, expenseFilters]);

  const loadExpenseDescriptionSuggestions = useCallback(async (prefix) => {
    return fetchDirectExpenseDescriptionSuggestions({ ledgerSlug, otherUserId }, { q: prefix });
  }, [ledgerSlug, otherUserId]);

  useEffect(() => { loadExpenses(1, false); }, [loadExpenses]);

  const currentUserId = String(user?._id || '');
  const currentBalance = Number(data?.currentBalancePaise || 0);
  const settlements = data?.settlements || [];
  const participants = data?.participants || [];
  const filterMembers = participants.map((person) => ({ id: String(person._id), name: person.name || 'Member' }));
  const peopleById = useMemo(() => new Map(participants.map((person) => [String(person._id), person])), [participants]);
  const ownSuggestions = (data?.suggestedSettlements || []).filter((item) => String(item.fromMemberId) === currentUserId);
  const ledgerPath = data?.ledgerSlug || ledgerSlug;

  function handlePaymentTargetChange(event) {
    const nextTarget = event.target.value;
    setPaymentTarget(nextTarget);
    const suggestion = ownSuggestions.find((item) => String(item.toMemberId) === nextTarget);
    setPaymentAmount(suggestion ? (Number(suggestion.amountPaise) / 100).toFixed(2) : '');
  }

  async function handleRecordPayment(event) {
    event.preventDefault();
    const amountPaise = parseRupeesToPaise(paymentAmount);
    const suggestion = ownSuggestions.find((item) => String(item.toMemberId) === String(paymentTarget));
    if (!suggestion || amountPaise === null || amountPaise <= 0 || amountPaise > Number(suggestion.amountPaise)) {
      setPaymentError('Enter a valid amount up to the suggested payment for the selected participant.'); return;
    }
    setSavingPayment(true); setPaymentError('');
    try {
      await createDirectSettlement(ledgerPath, paymentTarget, amountPaise);
      toast(`Payment to ${peopleById.get(paymentTarget)?.name || 'participant'} recorded. LedgerLoop did not transfer money.`);
      setPaymentOpen(false); await load();
    } catch (requestError) { setPaymentError(getApiErrorMessage(requestError, 'Could not record this payment.')); await load(); }
    finally { setSavingPayment(false); }
  }

  async function handleDelete(expense) {
    const confirmed = window.confirm(`Delete “${expense.description}” (${formatINRFromPaise(expense.totalPaise)})?\n\nThe expense will remain in the audit history, and its effect on this participant-set ledger will be reversed. Recorded settlements will remain unchanged.`);
    if (!confirmed) return;
    setBusyExpenseId(expense._id);
    try { await deleteDirectExpense(ledgerPath, expense._id); toast('Non-group expense deleted and ledger balance recalculated.'); await load(); await loadExpenses(1, false); }
    catch (requestError) { toast(getApiErrorMessage(requestError, 'Could not delete this expense.'), 'error'); await load(); await loadExpenses(1, false); }
    finally { setBusyExpenseId(''); }
  }

  async function handleReverse(expense) {
    const reason = window.prompt('Why are you reversing this expense?');
    if (!reason || reason.trim().length < 3) return;
    setBusyExpenseId(expense._id);
    try { await reverseDirectExpense(ledgerPath, expense._id, reason.trim()); toast('Non-group expense reversed. The original record has been preserved.'); await load(); await loadExpenses(1, false); }
    catch (requestError) { toast(getApiErrorMessage(requestError, 'Could not reverse this expense.'), 'error'); await load(); await loadExpenses(1, false); }
    finally { setBusyExpenseId(''); }
  }

  if (loading && !data) return <LoadingState label="Loading non-group expense history…" />;
  if (!data) return <div className="page-stack"><Link to="/direct-expenses" className="back-link"><ArrowLeft size={16} /> Back to Non-Group Expenses</Link><div className="inline-alert" role="alert">{error || 'This non-group ledger could not be found.'}</div><Button variant="secondary" onClick={load}><RefreshCw size={15} /> Try again</Button></div>;

  const balanceText = currentBalance > 0 ? `You are owed a net ${formatINRFromPaise(currentBalance)}` : currentBalance < 0 ? `You owe a net ${formatINRFromPaise(Math.abs(currentBalance))}` : 'Your balance is settled';

  return (
    <div className="page-stack direct-expenses-page">
      <Link to="/direct-expenses" className="back-link"><ArrowLeft size={16} /> Back to Non-Group Expenses</Link>
      <PageHeader eyebrow="NON-GROUP LEDGER" title={`${participants.length} participants`} description={participants.map((person) => person.name).join(' · ')} actions={<div className="direct-person-actions"><Button variant="secondary" onClick={async () => { await load(); await loadExpenses(1, false); }}><RefreshCw size={15} /> Refresh</Button><Link className="button button-primary" to="/direct-expenses/new" state={{ selectedPeople: participants.filter((person) => String(person._id) !== currentUserId) }}><Plus size={16} /> Add expense</Link></div>} />
      {error && <div className="inline-alert" role="alert">{error}</div>}

      <section className={`direct-balance-hero ${currentBalance > 0 ? 'direct-balance-hero-positive' : currentBalance < 0 ? 'direct-balance-hero-negative' : ''}`}>
        <div className="direct-balance-person"><UsersRound size={28} /><div><span>YOUR NET BALANCE IN THIS LEDGER</span><strong>{formatINRFromPaise(Math.abs(currentBalance))}</strong><p>{balanceText}</p></div></div>
        {currentBalance < 0 && ownSuggestions.length > 0 && <Button onClick={() => { setPaymentOpen((open) => !open); setPaymentError(''); }}><HandCoins size={16} /> Record payment</Button>}
        {currentBalance > 0 && <span className="direct-balance-note">Other participants owe you a combined net amount</span>}
        {currentBalance === 0 && <span className="direct-balance-note">No outstanding net balance</span>}
      </section>

      <section className="panel direct-ledger-balances-panel">
        <div className="panel-heading"><div><span className="eyebrow">MEMBER BALANCES</span><h2>Who owes whom</h2><p>Positive balances are owed money; negative balances need to pay.</p></div><span className="panel-icon"><UsersRound size={18} /></span></div>
        <div className="direct-ledger-member-balances">{(data.balances || []).map((balance) => {
          const person = peopleById.get(String(balance.memberId));
          const amount = Number(balance.balancePaise || 0);
          return <div className="direct-ledger-member-balance" key={balance.memberId}><Avatar name={person?.name || 'Member'} size="md" /><span>{String(balance.memberId) === currentUserId ? 'You' : person?.name || 'Member'}</span><strong className={amount > 0 ? 'direct-balance-positive' : amount < 0 ? 'direct-balance-negative' : ''}>{amount > 0 ? `Gets ${formatINRFromPaise(amount)}` : amount < 0 ? `Pays ${formatINRFromPaise(Math.abs(amount))}` : 'Settled'}</strong></div>;
        })}</div>
      </section>

      {ownSuggestions.length > 0 && <section className="panel direct-settlement-suggestions"><div className="panel-heading"><div><span className="eyebrow">SETTLEMENT PLAN</span><h2>Your suggested payments</h2><p>These payments reduce your outstanding balance in this participant set.</p></div><span className="panel-icon"><HandCoins size={18} /></span></div><div className="settlement-history-list">{ownSuggestions.map((item) => <div className="settlement-history-row" key={`${item.fromMemberId}-${item.toMemberId}`}><div className="settlement-history-icon"><HandCoins size={17} /></div><div className="settlement-history-copy"><strong>You pay {peopleById.get(String(item.toMemberId))?.name || 'participant'}</strong><span>Suggested settlement</span></div><strong className="settlement-history-amount">{formatINRFromPaise(item.amountPaise)}</strong></div>)}</div></section>}

      {paymentOpen && currentBalance < 0 && <form className="panel direct-payment-form" onSubmit={handleRecordPayment}><div><span className="eyebrow">RECORD A PAYMENT</span><h2>Record your payment</h2><p>This records a payment confirmation only. It does not transfer money.</p></div><div className="direct-payment-controls"><label className="field-label">Pay to<select className="text-input" value={paymentTarget} onChange={handlePaymentTargetChange} required>{ownSuggestions.map((item) => <option key={item.toMemberId} value={item.toMemberId}>{peopleById.get(String(item.toMemberId))?.name || 'Participant'}</option>)}</select></label><label className="direct-payment-amount"><span>₹</span><input value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} inputMode="decimal" aria-label="Payment amount" /></label><Button type="submit" loading={savingPayment}>Confirm payment <CheckCircle2 size={16} /></Button><Button type="button" variant="secondary" onClick={() => setPaymentOpen(false)}>Cancel</Button></div>{paymentError && <div className="form-alert" role="alert">{paymentError}</div>}</form>}

      <section className="panel direct-transactions-panel">
        <div className="panel-heading"><div><span className="eyebrow">SHARED COSTS</span><h2>Expense history</h2><p>Only expenses for this exact participant set appear here.</p></div><span className="panel-icon"><Clock3 size={18} /></span></div>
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
            <EmptyState icon={HandCoins} title={expensePagination.total === 0 && !expenseFilters.q && !expenseFilters.category && !expenseFilters.status && !expenseFilters.paidBy && !expenseFilters.participant && !expenseFilters.dateFrom && !expenseFilters.dateTo && !expenseFilters.minAmountPaise && !expenseFilters.maxAmountPaise ? 'No expenses in this ledger' : 'No matching expenses'} description={expensePagination.total === 0 && !expenseFilters.q && !expenseFilters.category && !expenseFilters.status && !expenseFilters.paidBy && !expenseFilters.participant && !expenseFilters.dateFrom && !expenseFilters.dateTo && !expenseFilters.minAmountPaise && !expenseFilters.maxAmountPaise ? 'Add a non-group expense to start tracking shared costs.' : 'Try changing your search or clearing some filters.'} action={<Link className="button button-primary button-sm" to="/direct-expenses/new" state={{ selectedPeople: participants.filter((person) => String(person._id) !== currentUserId) }}>Add an expense</Link>} />
        ) : (
          <div className="direct-transaction-list">{expenses.map((expense) => {
            const mySplit = (expense.splits || []).find((split) => idOf(split.memberId) === currentUserId);
            const canManage = idOf(expense.createdBy) === currentUserId || idOf(expense.paidBy) === currentUserId;
            const active = !expense.status || expense.status === 'active';
            const badge = statusBadge(expense);
            const splitLabels = (expense.splits || []).map((split) => `${idOf(split.memberId) === currentUserId ? 'You' : peopleById.get(idOf(split.memberId))?.name || 'Member'}: ${formatINRFromPaise(split.amountPaise)}`).join(' · ');
            return <article className={`direct-expense-row ${!active ? 'direct-expense-row-inactive' : ''}`} key={expense._id}><div className="direct-expense-row-main"><div className="direct-expense-row-icon"><HandCoins size={17} /></div><div className="direct-expense-row-copy"><strong>{expense.description}</strong><span>{getExpenseCategoryLabel(expense.category)} · {formatDate(expense.createdAt)} · Paid by {expense.paidBy?.name || 'Member'}</span><span>Your share {formatINRFromPaise(mySplit?.amountPaise || 0)} · {splitLabels}</span></div></div><div className="direct-expense-row-side"><strong>{formatINRFromPaise(expense.totalPaise)}</strong>{badge && <span className={`status-pill ${badge.tone}`}>{badge.label}</span>}</div>{active && canManage && <div className="direct-expense-row-actions"><Link className="direct-correct-link" to={`/direct-expenses/ledger/${ledgerPath}/expenses/${expense._id}/correct`} title="Correct expense">Correct</Link><button type="button" className="icon-button" title="Reverse expense" aria-label={`Reverse ${expense.description}`} disabled={busyExpenseId === expense._id} onClick={() => handleReverse(expense)}><Undo2 size={16} /></button><button type="button" className="icon-button direct-delete-button" title="Delete expense" aria-label={`Delete ${expense.description}`} disabled={busyExpenseId === expense._id} onClick={() => handleDelete(expense)}><Trash2 size={16} /></button></div>}</article>;
          })}</div>
        )}
        {expensePagination.hasMore && <div className="expense-load-more"><Button variant="secondary" size="sm" loading={expensesLoading} disabled={expensesLoading} onClick={() => loadExpenses(expensePagination.page + 1, true)}>Load more expenses</Button></div>}
      </section>

      <section className="panel recent-panel"><div className="panel-heading"><div><span className="eyebrow">PAYMENT RECORD</span><h2>Settlement history</h2><p>Recorded payments between participants in this ledger.</p></div><span className="panel-icon"><CheckCircle2 size={18} /></span></div>{settlements.length === 0 ? <EmptyState icon={CheckCircle2} title="No payments recorded" description="Recorded payments appear separately from expenses." /> : <div className="settlement-history-list">{settlements.map((settlement) => <div className="settlement-history-row" key={settlement._id}><div className="settlement-history-icon"><CheckCircle2 size={18} /></div><div className="settlement-history-copy"><strong>{idOf(settlement.fromMemberId) === currentUserId ? 'You' : peopleById.get(idOf(settlement.fromMemberId))?.name || 'Member'} paid {idOf(settlement.toMemberId) === currentUserId ? 'you' : peopleById.get(idOf(settlement.toMemberId))?.name || 'Member'}</strong><span>Recorded {formatDate(settlement.createdAt)}</span></div><strong className="settlement-history-amount">{formatINRFromPaise(settlement.amountPaise)}</strong><span className="status-pill status-active">Recorded</span></div>)}</div>}</section>
      <div className="direct-expense-footnote"><span className="direct-info-dot">i</span><span>Deleting or reversing an expense appends opposite ledger entries. Existing recorded payments are not deleted automatically.</span></div>
    </div>
  );
}
