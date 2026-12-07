import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Receipt, UsersRound } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { correctDirectExpense, fetchDirectLedger, fetchDirectPerson } from '../api/directExpenses';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import Avatar from '../components/Avatar';
import Button from '../components/Button';
import LoadingState from '../components/LoadingState';
import PageHeader from '../components/PageHeader';
import { FormField, SelectInput, TextInput } from '../components/FormField';
import { EXPENSE_CATEGORIES } from '../utils/expenseCategories';
import { formatINRFromPaise, parseRupeesToPaise } from '../utils/money';
import './DirectExpensesPage.css';

function distributeBasisPoints(count) {
  const base = Math.floor(10000 / count);
  const remainder = 10000 % count;
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0));
}
function bpsToString(bps) { return `${Math.floor(bps / 100)}.${String(bps % 100).padStart(2, '0')}`; }
function percentToBps(value) {
  const normalized = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(result) && result <= 10000 ? result : null;
}

export default function CorrectDirectExpensePage() {
  const { otherUserId, ledgerSlug, expenseId } = useParams();
  const ledgerKey = ledgerSlug || otherUserId;
  const isLegacyPair = !ledgerSlug;
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('Corrected expense details');
  const [form, setForm] = useState({ description: '', amount: '', paidBy: '', splitType: 'custom', category: 'uncategorized' });
  const [customAmounts, setCustomAmounts] = useState({});
  const [percentages, setPercentages] = useState({});

  useEffect(() => {
    let active = true;
    const loadLedger = isLegacyPair ? fetchDirectPerson(ledgerKey) : fetchDirectLedger(ledgerKey);
    loadLedger.then((result) => {
      if (!active) return;
      const expense = (result.expenses || []).find((item) => String(item._id) === String(expenseId));
      if (!expense) throw new Error('Non-group expense not found.');
      if (expense.status && expense.status !== 'active') throw new Error('Only active expenses can be corrected.');
      setData({ ...result, expense });
      const members = (result.participants || []).map((person) => ({ id: String(person._id), name: person.name }));
      const byId = Object.fromEntries((expense.splits || []).map((split) => [String(split.memberId?._id || split.memberId), (Number(split.amountPaise || 0) / 100).toFixed(2)]));
      const distribution = distributeBasisPoints(members.length);
      setCustomAmounts(Object.fromEntries(members.map((member) => [member.id, byId[member.id] || '0.00'])));
      setPercentages(Object.fromEntries(members.map((member, index) => [member.id, bpsToString(distribution[index])])));
      setForm({ description: expense.description || '', amount: (Number(expense.totalPaise || 0) / 100).toFixed(2), paidBy: String(expense.paidBy?._id || expense.paidBy), splitType: 'custom', category: expense.category || 'uncategorized' });
    }).catch((requestError) => { if (active) setError(getApiErrorMessage(requestError, 'Unable to load this expense.')); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [ledgerKey, isLegacyPair, expenseId]);

  const members = useMemo(() => (data?.participants || []).map((person) => ({ id: String(person._id), name: person.name, isYou: String(person._id) === String(user?._id) })), [data, user?._id]);
  const totalPaise = parseRupeesToPaise(form.amount);
  const customTotal = members.reduce((sum, member) => sum + (parseRupeesToPaise(customAmounts[member.id]) ?? 0), 0);
  const percentTotal = members.reduce((sum, member) => sum + (percentToBps(percentages[member.id]) ?? 0), 0);

  function updateForm(event) { setForm((current) => ({ ...current, [event.target.name]: event.target.value })); setError(''); }
  function changeSplitType(splitType) {
    setForm((current) => ({ ...current, splitType }));
    if (splitType === 'equal' && totalPaise !== null) {
      const base = Math.floor(totalPaise / members.length); let remainder = totalPaise % members.length;
      setCustomAmounts(Object.fromEntries(members.map((member) => { const amount = base + (remainder-- > 0 ? 1 : 0); return [member.id, (amount / 100).toFixed(2)]; })));
    }
    if (splitType === 'percentage') { const values = distributeBasisPoints(members.length); setPercentages(Object.fromEntries(members.map((member, index) => [member.id, bpsToString(values[index])] ))); }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!data) return;
    if (reason.trim().length < 3) { setError('Explain why this expense is being corrected.'); return; }
    if (totalPaise === null || totalPaise <= 0) { setError('Enter a valid amount with up to two decimal places.'); return; }
    if (form.description.trim().length < 2) { setError('Add a description of at least two characters.'); return; }
    let participants;
    if (form.splitType === 'equal') participants = members.map((member) => ({ memberId: member.id }));
    else if (form.splitType === 'percentage') {
      participants = members.map((member) => ({ memberId: member.id, percentageBps: percentToBps(percentages[member.id]) }));
      if (participants.some((item) => item.percentageBps === null) || percentTotal !== 10000) { setError('Percentages must add up to exactly 100.00%.'); return; }
    } else {
      participants = members.map((member) => ({ memberId: member.id, amountPaise: parseRupeesToPaise(customAmounts[member.id]) }));
      if (participants.some((item) => item.amountPaise === null) || customTotal !== totalPaise) { setError('Custom shares must add up exactly to the corrected amount.'); return; }
    }

    setSaving(true); setError('');
    try {
      await correctDirectExpense(ledgerKey, expenseId, {
        reason: reason.trim(),
        replacement: {
          participantIds: members.map((member) => member.id).sort(),
          description: form.description.trim(), totalPaise, paidBy: form.paidBy,
          splitType: form.splitType, category: form.category, participants,
        },
      }, { legacyPair: isLegacyPair });
      toast('Non-group expense corrected. The original remains in the audit history.');
      navigate(isLegacyPair ? `/direct-expenses/${ledgerKey}` : `/direct-expenses/ledger/${ledgerKey}`);
    } catch (requestError) { setError(getApiErrorMessage(requestError, 'Could not correct this expense.')); }
    finally { setSaving(false); }
  }

  const backTo = isLegacyPair ? `/direct-expenses/${ledgerKey}` : `/direct-expenses/ledger/${ledgerKey}`;
  if (loading) return <LoadingState label="Loading expense correction…" />;
  if (!data) return <div className="page-stack"><Link to={backTo} className="back-link"><ArrowLeft size={16} /> Back to Non-Group Expenses</Link><div className="inline-alert">{error || 'Expense unavailable.'}</div></div>;

  return (
    <div className="page-stack page-stack-narrow direct-expenses-page">
      <Link to={backTo} className="back-link"><ArrowLeft size={16} /> Back to non-group ledger</Link>
      <PageHeader eyebrow="AUDITED CORRECTION" title="Correct non-group expense" description="The original expense will be reversed and a replacement will be recorded atomically. The participant set stays unchanged." />
      <form className="expense-form-layout" onSubmit={handleSubmit}>
        <div className="panel expense-form-panel">
          <div className="form-section-heading"><span className="form-section-icon"><Receipt size={18} /></span><div><h2>Replacement details</h2><p>Original: {data.expense.description} · {formatINRFromPaise(data.expense.totalPaise)}</p></div></div>
          <FormField label="Correction reason"><TextInput value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} required /></FormField>
          <FormField label="Description"><TextInput name="description" value={form.description} onChange={updateForm} maxLength={160} required /></FormField>
          <FormField label="Corrected amount"><div className="amount-input-wrap"><span>₹</span><input className="amount-input" name="amount" value={form.amount} inputMode="decimal" onChange={updateForm} required /></div></FormField>
          <FormField label="Paid by"><SelectInput name="paidBy" value={form.paidBy} onChange={updateForm}>{members.map((member) => <option key={member.id} value={member.id}>{member.name}{member.isYou ? ' (You)' : ''}</option>)}</SelectInput></FormField>
          <FormField label="Category"><SelectInput name="category" value={form.category} onChange={updateForm}>{EXPENSE_CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</SelectInput></FormField>
        </div>
        <div className="panel split-form-panel">
          <div className="form-section-heading"><span className="form-section-icon form-icon-blue"><UsersRound size={18} /></span><div><h2>Replacement split</h2><p>All existing participants are retained. Adjust their shares below.</p></div></div>
          <div className="direct-split-people">{members.map((member) => <div className="direct-split-person" key={member.id}><Avatar name={member.name} size="md" /><span>{member.name}{member.isYou ? ' (You)' : ''}</span></div>)}</div>
          <div className="split-type-selector" role="group" aria-label="Replacement split type">{[{ value: 'equal', label: 'Equally' }, { value: 'percentage', label: 'By %' }, { value: 'custom', label: 'Custom' }].map((option) => <button type="button" key={option.value} className={form.splitType === option.value ? 'split-type-active' : ''} onClick={() => changeSplitType(option.value)}>{option.label}</button>)}</div>
          {form.splitType === 'percentage' && members.map((member) => <FormField key={member.id} label={`${member.name}${member.isYou ? ' (You)' : ''} percentage`}><div className="percentage-input-wrap"><input className="text-input" inputMode="decimal" value={percentages[member.id] || ''} onChange={(event) => setPercentages((current) => ({ ...current, [member.id]: event.target.value }))} /><span>%</span></div></FormField>)}
          {form.splitType === 'custom' && members.map((member) => <FormField key={member.id} label={`${member.name}${member.isYou ? ' (You)' : ''} share`}><div className="amount-input-wrap"><span>₹</span><input className="amount-input" inputMode="decimal" value={customAmounts[member.id] || ''} onChange={(event) => setCustomAmounts((current) => ({ ...current, [member.id]: event.target.value }))} /></div></FormField>)}
          <div className="expense-form-summary"><div><span>Corrected total</span><strong>{totalPaise === null ? '—' : formatINRFromPaise(totalPaise)}</strong></div><div><span>Participants</span><strong>{members.length}</strong></div></div>
          {form.splitType === 'percentage' && <p className={`direct-split-validation ${percentTotal === 10000 ? 'valid' : ''}`}>Allocated: {(percentTotal / 100).toFixed(2)}% / 100.00%</p>}
          {form.splitType === 'custom' && <p className={`direct-split-validation ${totalPaise !== null && customTotal === totalPaise ? 'valid' : ''}`}>Allocated: {formatINRFromPaise(customTotal)} / {totalPaise === null ? '—' : formatINRFromPaise(totalPaise)}</p>}
        </div>
        {error && <div className="form-alert" role="alert">{error}</div>}
        <div className="expense-form-actions"><Button variant="secondary" onClick={() => navigate(backTo)}>Cancel</Button><Button type="submit" loading={saving}>Save correction <ArrowRight size={16} /></Button></div>
      </form>
    </div>
  );
}
