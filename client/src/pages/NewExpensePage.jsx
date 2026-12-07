import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Info, Receipt, UsersRound } from 'lucide-react';
import { fetchGroup } from '../api/groups';
import { createExpense } from '../api/finance';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { parseRupeesToPaise, formatINRFromPaise } from '../utils/money';
import { EXPENSE_CATEGORIES } from '../utils/expenseCategories';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import Avatar from '../components/Avatar';
import LoadingState from '../components/LoadingState';
import { FormField, SelectInput, TextInput } from '../components/FormField';

function distributeBasisPoints(count) {
  if (!count) return {};
  const base = Math.floor(10000 / count);
  const remainder = 10000 % count;
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [index, base + (index < remainder ? 1 : 0)]));
}

function bpsToPercentString(bps) {
  return `${Math.floor(bps / 100)}.${String(bps % 100).padStart(2, '0')}`;
}

function percentToBps(value) {
  const normalized = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(bps) && bps <= 10000 ? bps : null;
}

function memberIdOf(member) {
  return String(member.userId?._id || member.userId);
}

export default function NewExpensePage() {
  const { groupId } = useParams();
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [group, setGroup] = useState(null);
  const [loadingGroup, setLoadingGroup] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ description: '', amount: '', paidBy: '', splitType: 'equal', category: 'uncategorized' });
  const [selectedIds, setSelectedIds] = useState([]);
  const [percentages, setPercentages] = useState({});
  const [customAmounts, setCustomAmounts] = useState({});

  useEffect(() => {
    let active = true;
    fetchGroup(groupId)
      .then((result) => {
        if (!active) return;
        setGroup(result);
        const ids = result.members
          .filter((member) => member.membershipStatus !== 'inactive')
          .map(memberIdOf);
        setSelectedIds(ids);
        const initialDistribution = distributeBasisPoints(ids.length);
        setPercentages(Object.fromEntries(ids.map((id, index) => [id, bpsToPercentString(initialDistribution[index])])));
        setForm((current) => ({
          ...current,
          paidBy: ids.includes(String(user?._id)) ? String(user._id) : ids[0] || '',
        }));
      })
      .catch((requestError) => setError(getApiErrorMessage(requestError, 'Unable to load group members.')))
      .finally(() => { if (active) setLoadingGroup(false); });
    return () => { active = false; };
  }, [groupId, user?._id]);

  const members = useMemo(() => (group?.members || []).filter((member) => member.membershipStatus !== 'inactive').map((member) => ({
    id: memberIdOf(member),
    name: member.userId?.name || 'Member',
    email: member.userId?.email || '',
    role: member.role,
  })), [group]);

  const totalPaise = parseRupeesToPaise(form.amount);
  const selectedMembers = members.filter((member) => selectedIds.includes(member.id));
  const customTotal = selectedMembers.reduce((sum, member) => sum + (parseRupeesToPaise(customAmounts[member.id]) ?? 0), 0);
  const percentTotal = selectedMembers.reduce((sum, member) => sum + (percentToBps(percentages[member.id]) ?? 0), 0);

  function updateForm(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
    setError('');
  }

  function toggleMember(memberId) {
    const next = selectedIds.includes(memberId)
      ? selectedIds.filter((id) => id !== memberId)
      : [...selectedIds, memberId];
    setSelectedIds(next);
    if (next.length > 0) {
      const distribution = distributeBasisPoints(next.length);
      setPercentages(Object.fromEntries(next.map((id, index) => [id, bpsToPercentString(distribution[index])])));
    }
    setError('');
  }

  function selectAllMembers() {
    const ids = members.map((member) => member.id);
    setSelectedIds(ids);
    const distribution = distributeBasisPoints(ids.length);
    setPercentages(Object.fromEntries(ids.map((id, index) => [id, bpsToPercentString(distribution[index])])));
    setError('');
  }

  function changeSplitType(value) {
    setForm((current) => ({ ...current, splitType: value }));
    if (value === 'percentage') {
      const distribution = distributeBasisPoints(selectedIds.length);
      setPercentages(Object.fromEntries(selectedIds.map((id, index) => [id, bpsToPercentString(distribution[index])])));
    }
    setError('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    if (totalPaise === null || totalPaise <= 0) {
      setError('Enter a valid amount with up to two decimal places.');
      return;
    }
    if (!form.description.trim() || form.description.trim().length < 2) {
      setError('Add a description of at least two characters.');
      return;
    }
    if (!selectedMembers.length) {
      setError('Choose at least one participant.');
      return;
    }
    if (!members.some((member) => member.id === form.paidBy)) {
      setError('Select a payer who is an active member of this group.');
      return;
    }

    let participants;
    if (form.splitType === 'equal') {
      participants = selectedMembers.map((member) => ({ memberId: member.id }));
    } else if (form.splitType === 'percentage') {
      const bps = selectedMembers.map((member) => ({
        memberId: member.id,
        percentageBps: percentToBps(percentages[member.id]),
      }));
      if (bps.some((item) => item.percentageBps === null) || bps.reduce((sum, item) => sum + item.percentageBps, 0) !== 10000) {
        setError('Percentages must be valid and add up to exactly 100.00%.');
        return;
      }
      participants = bps;
    } else {
      const allocations = selectedMembers.map((member) => ({
        memberId: member.id,
        amountPaise: parseRupeesToPaise(customAmounts[member.id]),
      }));
      if (allocations.some((item) => item.amountPaise === null)) {
        setError('Enter a valid share for every selected member.');
        return;
      }
      if (allocations.reduce((sum, item) => sum + item.amountPaise, 0) !== totalPaise) {
        setError('Custom shares must add up exactly to the expense total.');
        return;
      }
      participants = allocations;
    }

    setSaving(true);
    try {
      await createExpense(groupId, {
        description: form.description.trim(),
        totalPaise,
        paidBy: form.paidBy,
        splitType: form.splitType,
        category: form.category,
        participants,
      });
      toast('Expense saved and group balances updated.');
      navigate(`/groups/${groupId}`);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not save this expense.'));
    } finally {
      setSaving(false);
    }
  }

  if (loadingGroup) return <LoadingState label="Preparing expense form…" />;
  if (!group) return <div className="inline-alert">{error || 'Group could not be found.'}</div>;

  return (
    <div className="page-stack page-stack-narrow">
      <Link to={`/groups/${groupId}`} className="back-link"><ArrowLeft size={16} /> Back to {group.name}</Link>
      <PageHeader eyebrow="ADD TO THE LEDGER" title="Add an expense" description={`Record a shared cost in ${group.name}.`} />

      <form className="expense-form-layout" onSubmit={handleSubmit}>
        <div className="panel expense-form-panel">
          <div className="form-section-heading"><span className="form-section-icon"><Receipt size={18} /></span><div><h2>Expense details</h2><p>What was paid for, and how much?</p></div></div>
          <FormField label="Description"><TextInput name="description" value={form.description} onChange={updateForm} placeholder="e.g. Dinner, groceries, cab fare" maxLength={160} required /></FormField>
          <FormField label="Amount" hint="Enter the total amount in Indian rupees.">
            <div className="amount-input-wrap"><span>₹</span><input className="amount-input" name="amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={form.amount} onChange={updateForm} required /></div>
          </FormField>
          <FormField label="Paid by"><SelectInput name="paidBy" value={form.paidBy} onChange={updateForm} required>{members.map((member) => <option value={member.id} key={member.id}>{member.name}{member.id === String(user?._id) ? ' (You)' : ''}</option>)}</SelectInput></FormField>
          <FormField label="Category" hint="Optional classification for your spending insights. You can change it later.">
            <SelectInput name="category" value={form.category} onChange={updateForm}>
              {EXPENSE_CATEGORIES.map((category) => <option value={category.value} key={category.value}>{category.label}</option>)}
            </SelectInput>
          </FormField>
        </div>

        <div className="panel split-form-panel">
          <div className="form-section-heading"><span className="form-section-icon form-icon-blue"><UsersRound size={18} /></span><div><h2>Split this expense</h2><p>Choose who shares the cost and how.</p></div></div>
          <div className="split-type-selector" role="group" aria-label="Split type">
            {[
              { value: 'equal', label: 'Equally' },
              { value: 'percentage', label: 'By %' },
              { value: 'custom', label: 'Custom' },
            ].map((option) => <button type="button" key={option.value} className={form.splitType === option.value ? 'split-type-active' : ''} onClick={() => changeSplitType(option.value)}>{option.label}</button>)}
          </div>
          <div className="participant-heading"><span>Participants</span><button type="button" onClick={selectAllMembers}>Select all</button></div>
          <div className="participant-list">
            {members.map((member) => {
              const selected = selectedIds.includes(member.id);
              return (
                <div className={`participant-row ${selected ? 'participant-selected' : ''}`} key={member.id}>
                  <label className="participant-identity">
                    <input type="checkbox" checked={selected} onChange={() => toggleMember(member.id)} />
                    <Avatar name={member.name} size="sm" />
                    <span><strong>{member.name}{member.id === String(user?._id) ? ' (You)' : ''}</strong><small>{member.email}</small></span>
                  </label>
                  {selected && form.splitType === 'percentage' && <div className="split-value-input"><input aria-label={`${member.name} percentage`} inputMode="decimal" value={percentages[member.id] ?? ''} onChange={(event) => setPercentages((current) => ({ ...current, [member.id]: event.target.value }))} /><span>%</span></div>}
                  {selected && form.splitType === 'custom' && <div className="split-value-input"><span>₹</span><input aria-label={`${member.name} share in rupees`} inputMode="decimal" placeholder="0.00" value={customAmounts[member.id] ?? ''} onChange={(event) => setCustomAmounts((current) => ({ ...current, [member.id]: event.target.value }))} /></div>}
                  {selected && form.splitType === 'equal' && <span className="participant-equal-label">Equal share</span>}
                </div>
              );
            })}
          </div>
          {form.splitType === 'percentage' && <div className={`split-total-note ${percentTotal === 10000 ? 'split-total-valid' : 'split-total-invalid'}`}>Total allocation <strong>{(percentTotal / 100).toFixed(2)}%</strong> <span>{percentTotal === 10000 ? <Check size={14} /> : 'Must equal 100.00%'}</span></div>}
          {form.splitType === 'custom' && <div className={`split-total-note ${customTotal === totalPaise && totalPaise !== null ? 'split-total-valid' : 'split-total-invalid'}`}>Allocated <strong>{formatINRFromPaise(customTotal)}</strong><span>of {formatINRFromPaise(totalPaise || 0)}</span></div>}
          {form.splitType === 'equal' && <div className="split-info"><Info size={15} /><span>Any leftover paise are distributed deterministically so the shares always add up exactly.</span></div>}
        </div>

        <div className="expense-form-summary">
          <div><span>Expense total</span><strong>{formatINRFromPaise(totalPaise || 0)}</strong></div>
          <div><span>Split method</span><strong>{form.splitType === 'equal' ? 'Equal split' : form.splitType === 'percentage' ? 'Percentage split' : 'Custom amounts'}</strong></div>
          <div><span>Sharing with</span><strong>{selectedMembers.length} {selectedMembers.length === 1 ? 'person' : 'people'}</strong></div>
        </div>

        {error && <div className="form-alert" role="alert">{error}</div>}
        <div className="expense-form-actions"><Button variant="secondary" onClick={() => navigate(`/groups/${groupId}`)}>Cancel</Button><Button type="submit" loading={saving}>Save expense <ArrowRight size={16} /></Button></div>
      </form>
    </div>
  );
}
