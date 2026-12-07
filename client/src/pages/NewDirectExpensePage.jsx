import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Info, Receipt, Search, UsersRound, X } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { createDirectExpense, fetchDirectPerson, getDirectLedgerSlug } from '../api/directExpenses';
import { searchPeople } from '../api/people';
import { createIdempotencyKey } from '../api/finance';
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

const MAX_PARTICIPANTS = 20;

function distributeBasisPoints(count) {
  const base = Math.floor(10000 / count);
  const remainder = 10000 % count;
  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0));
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

function equalCustomAmounts(totalPaise, members) {
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0 || !members.length) return {};
  const sorted = [...members].sort((a, b) => a.id.localeCompare(b.id));
  const base = Math.floor(totalPaise / sorted.length);
  let remainder = totalPaise % sorted.length;
  const amounts = {};
  sorted.forEach((member) => {
    const amount = base + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    amounts[member.id] = (amount / 100).toFixed(2);
  });
  return amounts;
}

export default function NewDirectExpensePage() {
  const { otherUserId } = useParams();
  const location = useLocation();
  const { user } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [selectedPeople, setSelectedPeople] = useState(() => location.state?.selectedPeople || []);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [loading, setLoading] = useState(Boolean(otherUserId));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ description: '', amount: '', paidBy: String(user?._id || ''), splitType: 'equal', category: 'uncategorized' });
  const [percentages, setPercentages] = useState({});
  const [customAmounts, setCustomAmounts] = useState({});
  const expenseRequestRef = useRef(null);

  useEffect(() => {
    if (!otherUserId) { setLoading(false); return undefined; }
    let active = true;
    fetchDirectPerson(otherUserId)
      .then((result) => { if (active && result.person) setSelectedPeople((current) => current.some((item) => String(item._id) === String(result.person._id)) ? current : [...current, result.person]); })
      .catch((requestError) => { if (active) setError(getApiErrorMessage(requestError, 'Unable to load this person.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [otherUserId]);

  useEffect(() => {
    const normalized = query.trim();
    if (normalized.length < 2) { setResults([]); setSearching(false); return undefined; }
    let active = true;
    const timeoutId = window.setTimeout(async () => {
      setSearching(true);
      try {
        const matches = await searchPeople(normalized);
        if (active) setResults(matches);
      } catch (requestError) {
        if (active) setError(getApiErrorMessage(requestError, 'People search is temporarily unavailable.'));
      } finally { if (active) setSearching(false); }
    }, 300);
    return () => { active = false; window.clearTimeout(timeoutId); };
  }, [query]);

  const members = useMemo(() => [
    { id: String(user?._id || ''), name: user?.name || 'You', isYou: true },
    ...selectedPeople.map((person) => ({ id: String(person._id), name: person.name, isYou: false })),
  ].filter((member) => member.id), [selectedPeople, user?._id, user?.name]);
  const memberSignature = members.map((member) => member.id).join('|');
  const totalPaise = parseRupeesToPaise(form.amount);
  const percentTotal = members.reduce((sum, member) => sum + (percentToBps(percentages[member.id]) ?? 0), 0);
  const customTotal = members.reduce((sum, member) => sum + (parseRupeesToPaise(customAmounts[member.id]) ?? 0), 0);

  useEffect(() => {
    const distribution = distributeBasisPoints(members.length || 1);
    setPercentages(Object.fromEntries(members.map((member, index) => [member.id, bpsToPercentString(distribution[index])] )));
    setCustomAmounts(totalPaise !== null && totalPaise >= 0 ? equalCustomAmounts(totalPaise, members) : Object.fromEntries(members.map((member) => [member.id, '0.00'])));
  // Reinitialize allocations when participant membership changes; amount changes are handled below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberSignature]);

  function updateForm(event) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setError('');
    if (name === 'amount' && form.splitType === 'custom') {
      const paise = parseRupeesToPaise(value);
      if (paise !== null && paise >= 0) setCustomAmounts(equalCustomAmounts(paise, members));
    }
  }

  function addPerson(person) {
    if (String(person._id) === String(user?._id) || selectedPeople.some((item) => String(item._id) === String(person._id))) return;
    if (members.length >= MAX_PARTICIPANTS) { setError(`A non-group expense can have at most ${MAX_PARTICIPANTS} participants.`); return; }
    setSelectedPeople((current) => [...current, { _id: String(person._id), name: person.name }]);
    setQuery(''); setResults([]); setError(''); expenseRequestRef.current = null;
  }

  function removePerson(personId) {
    setSelectedPeople((current) => current.filter((person) => String(person._id) !== String(personId)));
    setError(''); expenseRequestRef.current = null;
  }

  function changeSplitType(value) {
    setForm((current) => ({ ...current, splitType: value }));
    if (value === 'percentage') {
      const distribution = distributeBasisPoints(members.length);
      setPercentages(Object.fromEntries(members.map((member, index) => [member.id, bpsToPercentString(distribution[index])] )));
    }
    if (value === 'custom' && totalPaise !== null) setCustomAmounts(equalCustomAmounts(totalPaise, members));
    setError('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    if (members.length < 2) { setError('Search and add at least one other LedgerLoop user.'); return; }
    if (totalPaise === null || totalPaise <= 0) { setError('Enter a valid amount with up to two decimal places.'); return; }
    if (form.description.trim().length < 2) { setError('Add a description of at least two characters.'); return; }

    let participants;
    if (form.splitType === 'equal') {
      participants = members.map((member) => ({ memberId: member.id }));
    } else if (form.splitType === 'percentage') {
      participants = members.map((member) => ({ memberId: member.id, percentageBps: percentToBps(percentages[member.id]) }));
      if (participants.some((item) => item.percentageBps === null) || percentTotal !== 10000) { setError('Percentages must be valid and add up to exactly 100.00%.'); return; }
    } else {
      participants = members.map((member) => ({ memberId: member.id, amountPaise: parseRupeesToPaise(customAmounts[member.id]) }));
      if (participants.some((item) => item.amountPaise === null) || customTotal !== totalPaise) { setError('Custom shares must be valid and add up exactly to the expense total.'); return; }
    }

    const participantIds = members.map((member) => member.id).sort();
    const payload = {
      participantIds,
      description: form.description.trim(),
      totalPaise,
      paidBy: form.paidBy,
      splitType: form.splitType,
      category: form.category,
      participants,
    };
    const requestSignature = JSON.stringify(payload);
    if (expenseRequestRef.current?.signature !== requestSignature) {
      expenseRequestRef.current = { signature: requestSignature, key: createIdempotencyKey('direct-expense') };
    }

    setSaving(true);
    try {
      await createDirectExpense(payload, expenseRequestRef.current.key);
      expenseRequestRef.current = null;
      const names = members.filter((member) => !member.isYou).map((member) => member.name);
      const ledgerSlug = getDirectLedgerSlug(participantIds);
      toast(`Non-Group Expense added with ${names.join(', ')}. Balances have been updated.`);
      navigate(`/direct-expenses/ledger/${ledgerSlug}`);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, 'Could not save this non-group expense.'));
    } finally { setSaving(false); }
  }

  if (loading) return <LoadingState label="Preparing non-group expense…" />;
  const backPath = '/direct-expenses';

  return (
    <div className="page-stack page-stack-narrow direct-expenses-page">
      <Link to={backPath} className="back-link"><ArrowLeft size={16} /> Back to Non-Group Expenses</Link>
      <PageHeader eyebrow="NON-GROUP SHARING" title="Add a non-group expense" description="Select any 2 to 20 verified LedgerLoop users. This exact participant set gets its own independent ledger—no group is created." />

      <form className="expense-form-layout" onSubmit={handleSubmit}>
        <div className="panel expense-form-panel">
          <div className="form-section-heading"><span className="form-section-icon"><Receipt size={18} /></span><div><h2>Expense details</h2><p>What was paid for, and how much?</p></div></div>
          <FormField label="Description"><TextInput name="description" value={form.description} onChange={updateForm} placeholder="e.g. Dinner, cab fare, movie tickets" maxLength={160} required /></FormField>
          <FormField label="Amount" hint="Enter the full bill amount in Indian rupees.">
            <div className="amount-input-wrap"><span>₹</span><input className="amount-input" name="amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={form.amount} onChange={updateForm} required /></div>
          </FormField>
          <FormField label="Paid by"><SelectInput name="paidBy" value={form.paidBy} onChange={updateForm} required>{members.map((member) => <option value={member.id} key={member.id}>{member.name}{member.isYou ? ' (You)' : ''}</option>)}</SelectInput></FormField>
          <FormField label="Category" hint="Used in personal analytics and budgets according to each participant's split share.">
            <SelectInput name="category" value={form.category} onChange={updateForm}>{EXPENSE_CATEGORIES.map((category) => <option value={category.value} key={category.value}>{category.label}</option>)}</SelectInput>
          </FormField>
        </div>

        <div className="panel split-form-panel">
          <div className="form-section-heading"><span className="form-section-icon form-icon-blue"><UsersRound size={18} /></span><div><h2>Participants</h2><p>Add the people sharing this expense. You are included automatically.</p></div></div>
          <div className="direct-search-field"><Search size={18} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by display name" maxLength={80} aria-label="Search people to add" /></div>
          {query.trim().length >= 2 && <div className="direct-search-results" aria-live="polite">{searching ? <p className="direct-search-state">Searching people…</p> : results.filter((person) => !members.some((member) => member.id === String(person._id))).length === 0 ? <p className="direct-search-state">No additional verified users found.</p> : results.filter((person) => !members.some((member) => member.id === String(person._id))).map((person) => <button className="direct-person-result direct-person-result-button" type="button" key={person._id} onClick={() => addPerson(person)}><Avatar name={person.name} size="sm" /><span className="direct-person-result-copy"><strong>{person.name}</strong><span>Tap to add participant</span></span><span className="direct-add-person-mark">+</span></button>)}</div>}

          <div className="direct-selected-participants">
            {members.map((member) => <div className="direct-selected-participant" key={member.id}><Avatar name={member.name} size="md" /><span>{member.name}{member.isYou ? ' (You)' : ''}</span>{member.isYou ? <small>Included</small> : <button type="button" className="icon-button" aria-label={`Remove ${member.name}`} onClick={() => removePerson(member.id)}><X size={15} /></button>}</div>)}
          </div>
          <p className="direct-split-validation">{members.length} / {MAX_PARTICIPANTS} participants selected</p>

          <div className="form-section-heading direct-split-heading"><span className="form-section-icon form-icon-blue"><UsersRound size={18} /></span><div><h2>Split the expense</h2><p>Choose how much each person is responsible for.</p></div></div>
          <div className="split-type-selector" role="group" aria-label="Split type">{[{ value: 'equal', label: 'Equally' }, { value: 'percentage', label: 'By %' }, { value: 'custom', label: 'Custom' }].map((option) => <button type="button" key={option.value} className={form.splitType === option.value ? 'split-type-active' : ''} onClick={() => changeSplitType(option.value)}>{option.label}</button>)}</div>

          {form.splitType === 'percentage' && members.map((member) => <FormField label={`${member.name}${member.isYou ? ' (You)' : ''} percentage`} key={member.id}><div className="percentage-input-wrap"><input className="text-input" inputMode="decimal" value={percentages[member.id] || ''} onChange={(event) => setPercentages((current) => ({ ...current, [member.id]: event.target.value }))} placeholder="0.00" /><span>%</span></div></FormField>)}
          {form.splitType === 'custom' && members.map((member) => <FormField label={`${member.name}${member.isYou ? ' (You)' : ''} share`} key={member.id}><div className="amount-input-wrap"><span>₹</span><input className="amount-input" inputMode="decimal" value={customAmounts[member.id] || ''} onChange={(event) => setCustomAmounts((current) => ({ ...current, [member.id]: event.target.value }))} placeholder="0.00" /></div></FormField>)}

          <div className="expense-form-summary"><div><span>Full bill</span><strong>{totalPaise === null ? '—' : formatINRFromPaise(totalPaise)}</strong></div><div><span>People</span><strong>{members.length}</strong></div><div><span>Split type</span><strong>{form.splitType === 'equal' ? 'Equal' : form.splitType === 'percentage' ? 'Percentage' : 'Custom'}</strong></div></div>
          {form.splitType === 'percentage' && <p className={`direct-split-validation ${percentTotal === 10000 ? 'valid' : ''}`}>Allocated: {(percentTotal / 100).toFixed(2)}% / 100.00%</p>}
          {form.splitType === 'custom' && <p className={`direct-split-validation ${totalPaise !== null && customTotal === totalPaise ? 'valid' : ''}`}>Allocated: {formatINRFromPaise(customTotal)} / {totalPaise === null ? '—' : formatINRFromPaise(totalPaise)}</p>}
          <div className="direct-info-note"><Info size={16} /><span>Every exact participant set has a separate ledger. Your balances with overlapping but different participant sets never offset each other.</span></div>
        </div>
        {error && <div className="form-alert" role="alert">{error}</div>}
        <div className="expense-form-actions"><Button variant="secondary" onClick={() => navigate(backPath)}>Cancel</Button><Button type="submit" loading={saving} disabled={members.length < 2}>Save non-group expense <ArrowRight size={16} /></Button></div>
      </form>
    </div>
  );
}
