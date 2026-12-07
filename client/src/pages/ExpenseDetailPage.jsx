import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  FileClock,
  Info,
  PencilLine,
  ReceiptText,
  ShieldCheck,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react';
import { fetchGroup } from '../api/groups';
import { correctExpense, createIdempotencyKey, deleteExpense, fetchExpense, updateExpenseCategory } from '../api/finance';
import { getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import Avatar from '../components/Avatar';
import Button from '../components/Button';
import { FormField, SelectInput, TextInput } from '../components/FormField';
import LoadingState from '../components/LoadingState';
import PageHeader from '../components/PageHeader';
import { formatDate, formatINRFromPaise, parseRupeesToPaise } from '../utils/money';
import { EXPENSE_CATEGORIES, getExpenseCategoryLabel } from '../utils/expenseCategories';
import './ExpenseDetailPage.css';

function idOf(value) {
  return String(value?._id || value || '');
}

function toRupeesInput(paise) {
  const value = Number(paise);
  if (!Number.isSafeInteger(value)) return '';
  return (value / 100).toFixed(2);
}

function distributeBasisPoints(count) {
  if (!count) return [];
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
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(result) && result <= 10000 ? result : null;
}

function memberFromGroup(member) {
  const person = member.userId;
  return {
    id: idOf(person),
    name: person?.name || 'Group member',
    email: person?.email || '',
    role: member.role,
  };
}

export default function ExpenseDetailPage() {
  const { groupId, expenseId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();
  const correctionAttempt = useRef(null);
  const deletionAttempt = useRef(null);

  const [group, setGroup] = useState(null);
  const [expense, setExpense] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [categorySaving, setCategorySaving] = useState(false);
  const [categoryDraft, setCategoryDraft] = useState('uncategorized');
  const [formError, setFormError] = useState('');
  const [form, setForm] = useState({
    reason: '',
    description: '',
    amount: '',
    paidBy: '',
    splitType: 'custom',
  });
  const [selectedIds, setSelectedIds] = useState([]);
  const [percentages, setPercentages] = useState({});
  const [customAmounts, setCustomAmounts] = useState({});

  const loadPage = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [groupResult, expenseResult] = await Promise.all([
        fetchGroup(groupId),
        fetchExpense(groupId, expenseId),
      ]);
      if (!expenseResult) {
        setGroup(groupResult);
        setExpense(null);
        setLoadError('This expense could not be found in the selected group.');
        return;
      }
      setGroup(groupResult);
      setExpense(expenseResult);
      setCategoryDraft(expenseResult.category || 'uncategorized');
    } catch (error) {
      setLoadError(getApiErrorMessage(error, 'Unable to load this expense.'));
    } finally {
      setLoading(false);
    }
  }, [groupId, expenseId]);

  useEffect(() => {
    loadPage();
  }, [loadPage]);

  const allMembers = useMemo(
    () => (group?.members || []).map(memberFromGroup),
    [group],
  );
  const members = useMemo(
    () => (group?.members || []).filter((member) => member.membershipStatus !== 'inactive').map(memberFromGroup),
    [group],
  );
  const memberMap = useMemo(
    () => new Map(allMembers.map((member) => [member.id, member])),
    [allMembers],
  );
  const ownerId = idOf(group?.createdBy);
  const currentUserId = idOf(user);
  const creatorId = idOf(expense?.createdBy);
  const isOwner = Boolean(currentUserId && ownerId === currentUserId);
  const isCreator = Boolean(currentUserId && creatorId === currentUserId);
  const payer = expense?.paidBy;
  const isPayer = Boolean(currentUserId && idOf(payer) === currentUserId);
  const isReversed = expense?.status === 'reversed';
  const isDeleted = expense?.status === 'deleted';
  const isActive = Boolean(expense && !isReversed && !isDeleted);
  const canCorrect = Boolean(expense && isActive && (isOwner || isCreator || isPayer));
  const canDelete = Boolean(expense && isActive && (isOwner || isPayer));
  const canChangeCategory = Boolean(expense && isActive && (isOwner || isCreator || isPayer));
  const payerName = payer?.name || memberMap.get(idOf(payer))?.name || 'Group member';
  const splits = expense?.splits || [];
  const splitTotal = splits.reduce((sum, split) => sum + Number(split.amountPaise || 0), 0);

  function openCorrection() {
    const activeIds = new Set(members.map((member) => member.id));
    const initialSelected = splits.map((split) => idOf(split.memberId)).filter((memberId) => activeIds.has(memberId));
    const distribution = distributeBasisPoints(initialSelected.length);
    const initialPercentages = Object.fromEntries(
      initialSelected.map((memberId, index) => [memberId, bpsToPercentString(distribution[index])]),
    );
    const initialAmounts = Object.fromEntries(
      splits.map((split) => [idOf(split.memberId), toRupeesInput(split.amountPaise)]),
    );

    setSelectedIds(initialSelected);
    setPercentages(initialPercentages);
    setCustomAmounts(initialAmounts);
    setForm({
      reason: '',
      description: expense.description || '',
      amount: toRupeesInput(expense.totalPaise),
      paidBy: activeIds.has(idOf(expense.paidBy)) ? idOf(expense.paidBy) : (members[0]?.id || ''),
      // Persisted percentage splits contain final paise, not original basis points.
      // Start those as custom to preserve their exact original allocations.
      splitType: expense.splitType === 'equal' ? 'equal' : 'custom',
    });
    setFormError('');
    correctionAttempt.current = null;
    setCorrectionOpen(true);
  }

  function updateForm(event) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFormError('');
  }

  function toggleParticipant(memberId) {
    const next = selectedIds.includes(memberId)
      ? selectedIds.filter((id) => id !== memberId)
      : [...selectedIds, memberId];
    setSelectedIds(next);
    const distributed = distributeBasisPoints(next.length);
    setPercentages(Object.fromEntries(
      next.map((id, index) => [id, bpsToPercentString(distributed[index])]),
    ));
    setFormError('');
  }

  function setSplitType(splitType) {
    setForm((current) => ({ ...current, splitType }));
    if (splitType === 'percentage') {
      const distributed = distributeBasisPoints(selectedIds.length);
      setPercentages(Object.fromEntries(
        selectedIds.map((id, index) => [id, bpsToPercentString(distributed[index])]),
      ));
    }
    setFormError('');
  }

  const totalPaise = parseRupeesToPaise(form.amount);
  const selectedMembers = members.filter((member) => selectedIds.includes(member.id));
  const percentageValues = selectedMembers.map((member) => percentToBps(percentages[member.id]));
  const percentageTotal = percentageValues.reduce((sum, value) => sum + (value ?? 0), 0);
  const customTotal = selectedMembers.reduce(
    (sum, member) => sum + (parseRupeesToPaise(customAmounts[member.id]) ?? 0),
    0,
  );

  async function handleCorrectionSubmit(event) {
    event.preventDefault();
    setFormError('');

    if (!form.reason.trim() || form.reason.trim().length < 3) {
      setFormError('Add a correction reason of at least three characters.');
      return;
    }
    if (!form.description.trim() || form.description.trim().length < 2) {
      setFormError('Description must contain at least two characters.');
      return;
    }
    if (totalPaise === null || totalPaise <= 0) {
      setFormError('Enter a valid amount with up to two decimal places.');
      return;
    }
    if (!members.some((member) => member.id === form.paidBy)) {
      setFormError('Select a payer who belongs to this group.');
      return;
    }
    if (!selectedMembers.length) {
      setFormError('Choose at least one participant. The payer does not have to participate.');
      return;
    }

    let participants;
    if (form.splitType === 'equal') {
      participants = selectedMembers.map((member) => ({ memberId: member.id }));
    } else if (form.splitType === 'percentage') {
      if (percentageValues.some((value) => value === null) || percentageTotal !== 10000) {
        setFormError('Percentages must be valid and add up to exactly 100.00%.');
        return;
      }
      participants = selectedMembers.map((member) => ({
        memberId: member.id,
        percentageBps: percentToBps(percentages[member.id]),
      }));
    } else {
      const allocations = selectedMembers.map((member) => ({
        memberId: member.id,
        amountPaise: parseRupeesToPaise(customAmounts[member.id]),
      }));
      if (allocations.some((item) => item.amountPaise === null)) {
        setFormError('Enter a valid share for every selected participant.');
        return;
      }
      if (allocations.reduce((sum, item) => sum + item.amountPaise, 0) !== totalPaise) {
        setFormError('Custom shares must add up exactly to the corrected expense total.');
        return;
      }
      participants = allocations;
    }

    const payload = {
      reason: form.reason.trim(),
      replacement: {
        description: form.description.trim(),
        totalPaise,
        paidBy: form.paidBy,
        splitType: form.splitType,
        category: expense.category || 'uncategorized',
        participants,
      },
    };
    const fingerprint = JSON.stringify(payload);
    if (correctionAttempt.current?.fingerprint !== fingerprint) {
      correctionAttempt.current = {
        fingerprint,
        key: createIdempotencyKey('expense-correction'),
      };
    }

    setSaving(true);
    try {
      const result = await correctExpense(
        groupId,
        expenseId,
        payload,
        correctionAttempt.current.key,
      );
      const replacementId = result.replacementExpense?._id;
      if (!replacementId) {
        throw new Error('The correction was saved, but the replacement expense ID was missing from the response. Refresh this page before retrying.');
      }
      toast(result.idempotentReplay
        ? 'Your previous correction was recovered successfully.'
        : 'Expense corrected. The original history has been preserved.');
      navigate(`/groups/${groupId}/expenses/${replacementId}`, { replace: true });
    } catch (error) {
      setFormError(getApiErrorMessage(error, 'Could not correct this expense. Your changes have not been confirmed.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveCategory() {
    if (!canChangeCategory || !categoryDraft) return;
    if (categoryDraft === (expense.category || 'uncategorized')) return;

    setCategorySaving(true);
    try {
      const updatedExpense = await updateExpenseCategory(groupId, expenseId, categoryDraft);
      setExpense((current) => ({
        ...current,
        category: updatedExpense.category || 'uncategorized',
        categoryUpdatedAt: updatedExpense.categoryUpdatedAt,
        categoryUpdatedBy: updatedExpense.categoryUpdatedBy,
      }));
      setCategoryDraft(updatedExpense.category || 'uncategorized');
      toast('Expense category updated. Group balances were not changed.');
    } catch (error) {
      toast(getApiErrorMessage(error, 'Could not update the expense category.'), 'error');
    } finally {
      setCategorySaving(false);
    }
  }

  async function handleDeleteExpense() {
    const confirmed = window.confirm(
      `Delete "${expense.description}"?\n\nIts effect will be removed from current group balances, but the original record and audit history will be preserved. Any settlements already recorded will remain unchanged and may create a new balance. This action cannot be undone.`,
    );
    if (!confirmed) return;

    if (!deletionAttempt.current) {
      deletionAttempt.current = createIdempotencyKey('expense-deletion');
    }

    setDeleting(true);
    try {
      const result = await deleteExpense(groupId, expenseId, deletionAttempt.current);
      toast(result?.idempotentReplay
        ? 'The previous deletion was recovered successfully.'
        : 'Expense deleted from active group balances. Its history has been preserved.');
      navigate(`/groups/${groupId}`, { replace: true });
    } catch (error) {
      toast(getApiErrorMessage(error, 'Could not delete this expense.'), 'error');
    } finally {
      setDeleting(false);
    }
  }

  if (loading) return <LoadingState label="Opening expense details…" />;
  if (loadError || !expense) {
    return (
      <div className="page-stack">
        <Link to={`/groups/${groupId}`} className="back-link"><ArrowLeft size={16} /> Back to group</Link>
        <div className="inline-alert" role="alert">{loadError || 'Expense not found.'}</div>
      </div>
    );
  }

  const reversedByExpense = expense.reversedByExpense;
  const correctsExpense = expense.correctsExpense;
  const createdByName = expense.createdBy?.name || 'Group member';

  return (
    <div className="page-stack expense-detail-page">
      <Link to={`/groups/${groupId}`} className="back-link"><ArrowLeft size={16} /> Back to {group?.name || 'group'}</Link>
      <PageHeader
        eyebrow="EXPENSE RECORD"
        title={expense.description}
        description={`${group?.name || 'Group'} · Recorded ${formatDate(expense.createdAt)}`}
        actions={canCorrect || canDelete ? (
          <div className="expense-detail-actions">
            {canDelete && (
              <Button variant="danger" onClick={handleDeleteExpense} loading={deleting} disabled={deleting || saving}>
                <Trash2 size={15} /> Delete expense
              </Button>
            )}
            {canCorrect && <Button onClick={openCorrection}><PencilLine size={16} /> Correct expense</Button>}
          </div>
        ) : null}
      />

      <section className="expense-detail-hero panel">
        <div className="expense-detail-hero-top">
          <div className="expense-detail-icon"><ReceiptText size={21} /></div>
          {!isActive && (
            <span className={`status-pill ${isDeleted ? 'status-muted' : reversedByExpense ? 'status-corrected' : 'status-reversed'}`}>
              {isDeleted ? 'Deleted expense' : reversedByExpense ? 'Corrected expense' : 'Reversed expense'}
            </span>
          )}
        </div>
        <span className="eyebrow">TOTAL RECORDED</span>
        <strong className="expense-detail-total">{formatINRFromPaise(expense.totalPaise)}</strong>
        <p className="expense-detail-subtitle">{splits.length} {splits.length === 1 ? 'participant' : 'participants'} · {expense.splitType} split</p>
        <div className="expense-detail-meta-grid">
          <div className="expense-detail-meta-item">
            <span>Paid by</span>
            <div className="expense-detail-person"><Avatar name={payerName} size="sm" /><strong>{payerName}</strong></div>
          </div>
          <div className="expense-detail-meta-item">
            <span>Recorded by</span>
            <div className="expense-detail-person"><Avatar name={createdByName} size="sm" /><strong>{createdByName}</strong></div>
          </div>
          <div className="expense-detail-meta-item">
            <span>Expense date</span>
            <strong>{formatDate(expense.createdAt)}</strong>
          </div>
          <div className="expense-detail-meta-item expense-category-meta-item">
            <span>Category</span>
            {canChangeCategory ? (
              <div className="expense-category-editor">
                <SelectInput
                  value={categoryDraft}
                  onChange={(event) => setCategoryDraft(event.target.value)}
                  aria-label="Expense category"
                >
                  {EXPENSE_CATEGORIES.map((category) => (
                    <option value={category.value} key={category.value}>{category.label}</option>
                  ))}
                </SelectInput>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleSaveCategory}
                  loading={categorySaving}
                  disabled={categorySaving || categoryDraft === (expense.category || 'uncategorized')}
                >
                  Save
                </Button>
              </div>
            ) : (
              <strong>{getExpenseCategoryLabel(expense.category || 'uncategorized')}</strong>
            )}
          </div>
        </div>
      </section>

      <div className="expense-detail-grid">
        <section className="panel expense-breakdown-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">WHO SHARES THE COST</span><h2>Split breakdown</h2><p>Each participant's recorded share.</p></div>
            <span className="panel-icon"><UsersRound size={18} /></span>
          </div>
          <div className="expense-split-list">
            {splits.map((split) => {
              const memberId = idOf(split.memberId);
              const person = split.memberId?.name ? split.memberId : memberMap.get(memberId);
              return (
                <div className="expense-split-row" key={memberId}>
                  <div className="expense-detail-person"><Avatar name={person?.name || 'Member'} size="md" /><div><strong>{person?.name || 'Group member'}</strong><span>{person?.email || ''}</span></div></div>
                  <strong className="expense-split-amount">{formatINRFromPaise(split.amountPaise)}</strong>
                </div>
              );
            })}
          </div>
          <div className="expense-breakdown-total"><span>Total allocated</span><strong>{formatINRFromPaise(splitTotal)}</strong></div>
          {idOf(expense.paidBy) && !splits.some((split) => idOf(split.memberId) === idOf(expense.paidBy)) && (
            <div className="expense-detail-note"><Info size={16} /><span>{payerName} paid this expense but is not included in the split. The payer and participants are tracked independently.</span></div>
          )}
        </section>

        <aside className="panel expense-audit-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">RECORD HISTORY</span><h2>Audit trail</h2><p>Changes are recorded, not erased.</p></div>
            <span className="panel-icon"><FileClock size={18} /></span>
          </div>
          <div className="expense-audit-item">
            <span className="audit-marker audit-marker-active"><CheckCircle2 size={14} /></span>
            <div><strong>Expense recorded</strong><span>{createdByName} · {formatDate(expense.createdAt)}</span></div>
          </div>
          {expense.categoryUpdatedAt && (
            <div className="expense-audit-item">
              <span className="audit-marker"><PencilLine size={14} /></span>
              <div>
                <strong>Category reclassified</strong>
                <span>{expense.categoryUpdatedBy?.name || 'Group member'} · {formatDate(expense.categoryUpdatedAt)}</span>
                <span>Now classified as {getExpenseCategoryLabel(expense.category || 'uncategorized')}</span>
              </div>
            </div>
          )}
          {expense.status === 'reversed' && (
            <div className="expense-audit-item">
              <span className="audit-marker"><Clock3 size={14} /></span>
              <div>
                <strong>{reversedByExpense ? 'Corrected' : 'Reversed'}</strong>
                <span>{expense.reversalReason || 'A reversal was recorded'}{expense.reversedAt ? ` · ${formatDate(expense.reversedAt)}` : ''}</span>
                {reversedByExpense?._id && (
                  <Link className="expense-history-link" to={`/groups/${groupId}/expenses/${reversedByExpense._id}`}>
                    View replacement expense <ArrowRight size={13} />
                  </Link>
                )}
              </div>
            </div>
          )}
          {isDeleted && (
            <div className="expense-audit-item expense-audit-item-deleted">
              <span className="audit-marker"><Trash2 size={14} /></span>
              <div>
                <strong>Expense deleted</strong>
                <span>{expense.deletedBy?.name || 'Payer or group owner'}{expense.deletedAt ? ` · ${formatDate(expense.deletedAt)}` : ''}</span>
                {expense.deletionReason && <span>Reason: {expense.deletionReason}</span>}
              </div>
            </div>
          )}
          {correctsExpense?._id && (
            <div className="expense-related-record">
              <span>Replaces an earlier record</span>
              <Link to={`/groups/${groupId}/expenses/${correctsExpense._id}`}>
                {correctsExpense.description || 'View original expense'} <ArrowRight size={14} />
              </Link>
            </div>
          )}
          {!expense.reversedAt && isActive && (
            <div className="expense-audit-footnote"><ShieldCheck size={15} /><span>Financial history is append-only. Corrections create compensating entries and preserve this record.</span></div>
          )}
        </aside>
      </div>

      {expense.status === 'reversed' && (
        <div className="expense-reversed-banner">
          <Info size={18} />
          <div><strong>This expense is no longer active.</strong><span>{reversedByExpense ? 'A replacement expense is linked above.' : 'Its financial impact has been reversed; the original record remains in history.'}</span></div>
        </div>
      )}
      {isDeleted && (
        <div className="expense-deleted-banner">
          <Info size={18} />
          <div><strong>This expense has been deleted from active balances.</strong><span>The original expense and audit history are preserved. Previously recorded settlements remain unchanged.</span></div>
        </div>
      )}

      {correctionOpen && (
        <div className="expense-correction-overlay" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving) setCorrectionOpen(false);
        }}>
          <section className="expense-correction-dialog" role="dialog" aria-modal="true" aria-labelledby="correction-title">
            <div className="expense-correction-heading">
              <div><span className="eyebrow">PRESERVE THE PAPER TRAIL</span><h2 id="correction-title">Correct this expense</h2><p>The original record will be reversed and a replacement will be created in one transaction.</p></div>
              <button className="icon-button" type="button" onClick={() => setCorrectionOpen(false)} disabled={saving} aria-label="Close correction form"><X size={18} /></button>
            </div>
            <div className="correction-original-summary">
              <span>Current recorded amount</span>
              <strong>{formatINRFromPaise(expense.totalPaise)}</strong>
              <small>{expense.description}</small>
            </div>
            <form className="expense-correction-form" onSubmit={handleCorrectionSubmit}>
              <FormField label="Why are you correcting this expense?" hint="This reason is stored in the audit trail.">
                <TextInput name="reason" value={form.reason} onChange={updateForm} placeholder="e.g. Correcting the receipt total" minLength={3} maxLength={300} required />
              </FormField>
              <div className="correction-form-grid">
                <FormField label="Description">
                  <TextInput name="description" value={form.description} onChange={updateForm} maxLength={160} minLength={2} required />
                </FormField>
                <FormField label="Correct total (₹)">
                  <TextInput name="amount" value={form.amount} onChange={updateForm} inputMode="decimal" placeholder="0.00" required />
                </FormField>
              </div>
              <FormField label="Paid by" hint="The payer must be a group member, but does not need to be a participant.">
                <SelectInput name="paidBy" value={form.paidBy} onChange={updateForm} required>
                  {members.map((member) => <option key={member.id} value={member.id}>{member.name}{member.id === currentUserId ? ' (You)' : ''}</option>)}
                </SelectInput>
              </FormField>
              <div className="correction-split-heading"><div><strong>Split the corrected amount</strong><span>Choose who should share the corrected cost.</span></div><span>{selectedMembers.length} selected</span></div>
              <div className="split-type-selector" role="group" aria-label="Corrected split type">
                {[
                  { value: 'equal', label: 'Equally' },
                  { value: 'percentage', label: 'By %' },
                  { value: 'custom', label: 'Custom' },
                ].map((option) => (
                  <button type="button" key={option.value} className={form.splitType === option.value ? 'split-type-active' : ''} onClick={() => setSplitType(option.value)}>{option.label}</button>
                ))}
              </div>
              <div className="correction-participant-list">
                {members.map((member) => {
                  const selected = selectedIds.includes(member.id);
                  return (
                    <div className={`correction-participant-row ${selected ? 'participant-selected' : ''}`} key={member.id}>
                      <label className="participant-identity">
                        <input type="checkbox" checked={selected} onChange={() => toggleParticipant(member.id)} />
                        <Avatar name={member.name} size="sm" />
                        <span><strong>{member.name}</strong><small>{member.email}</small></span>
                      </label>
                      {selected && form.splitType === 'percentage' && (
                        <div className="correction-share-input"><TextInput aria-label={`${member.name} percentage`} inputMode="decimal" value={percentages[member.id] || ''} onChange={(event) => setPercentages((current) => ({ ...current, [member.id]: event.target.value }))} /><span>%</span></div>
                      )}
                      {selected && form.splitType === 'custom' && (
                        <div className="correction-share-input"><span>₹</span><TextInput aria-label={`${member.name} amount`} inputMode="decimal" value={customAmounts[member.id] ?? ''} onChange={(event) => setCustomAmounts((current) => ({ ...current, [member.id]: event.target.value }))} /></div>
                      )}
                      {selected && form.splitType === 'equal' && <span className="correction-equal-label">Equal share</span>}
                    </div>
                  );
                })}
              </div>
              <div className="correction-validation-summary">
                <div><span>Corrected total</span><strong>{formatINRFromPaise(totalPaise ?? 0)}</strong></div>
                {form.splitType === 'custom' && <div><span>Custom shares</span><strong className={customTotal === totalPaise ? 'correction-valid' : 'correction-invalid'}>{formatINRFromPaise(customTotal)}</strong></div>}
                {form.splitType === 'percentage' && <div><span>Percentage total</span><strong className={percentageTotal === 10000 ? 'correction-valid' : 'correction-invalid'}>{(percentageTotal / 100).toFixed(2)}%</strong></div>}
                {form.splitType === 'equal' && <div><span>Participants</span><strong>{selectedMembers.length}</strong></div>}
              </div>
              {formError && <div className="form-alert" role="alert">{formError}</div>}
              <div className="expense-correction-warning"><Info size={16} /><span>Submitting this correction does not refund or transfer money. It updates the group's recorded balances and preserves the original transaction history.</span></div>
              <div className="expense-correction-actions">
                <Button type="button" variant="secondary" onClick={() => setCorrectionOpen(false)} disabled={saving}>Cancel</Button>
                <Button type="submit" loading={saving} disabled={saving || !members.length}><PencilLine size={15} /> Save correction</Button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
