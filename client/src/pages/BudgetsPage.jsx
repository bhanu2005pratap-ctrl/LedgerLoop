import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Pencil,
  PiggyBank,
  Plus,
  Target,
  Trash2,
  Wallet,
} from 'lucide-react';
import { deleteBudget, fetchBudgets, saveBudget } from '../api/budgets';
import { getApiErrorMessage } from '../api/client';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import PageHeader from '../components/PageHeader';
import StatCard from '../components/StatCard';
import { useToast } from '../context/ToastContext';
import { EXPENSE_CATEGORIES, getExpenseCategoryLabel } from '../utils/expenseCategories';
import { formatINRFromPaise, parseRupeesToPaise } from '../utils/money';
import './BudgetsPage.css';

function getCurrentIstMonth() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  return `${year}-${month}`;
}

function formatMonthLabel(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(Date.UTC(year, monthNumber - 1, 15, 12)));
}

function statusCopy(item) {
  if (item.status === 'over') {
    return { label: `Over by ${formatINRFromPaise(Math.abs(item.remainingPaise))}`, tone: 'over' };
  }
  if (item.status === 'at') return { label: 'At your limit', tone: 'at' };
  if (item.status === 'near') return { label: 'Near your limit', tone: 'near' };
  if (item.status === 'within') return { label: 'Within budget', tone: 'within' };
  return { label: 'No limit set', tone: 'unbudgeted' };
}

export default function BudgetsPage() {
  const { toast } = useToast();
  const [month, setMonth] = useState(getCurrentIstMonth);
  const [budgetData, setBudgetData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [formOpen, setFormOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState(null);
  const [category, setCategory] = useState('food');
  const [limitInput, setLimitInput] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingCategory, setDeletingCategory] = useState('');
  const [formRevealKey, setFormRevealKey] = useState(0);
  const budgetEditorRef = useRef(null);

  useEffect(() => {
    if (!formOpen || formRevealKey === 0) return undefined;

    const frame = window.requestAnimationFrame(() => {
      budgetEditorRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [formOpen, formRevealKey]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');

    fetchBudgets(month)
      .then((result) => {
        if (active) setBudgetData(result);
      })
      .catch((requestError) => {
        if (active) {
          setBudgetData(null);
          setError(getApiErrorMessage(requestError, 'We could not load your monthly budgets.'));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [month, reloadKey]);

  const categories = budgetData?.categories || [];
  const summary = budgetData?.summary || {};
  const configuredCategories = useMemo(
    () => new Set(categories.filter((item) => item.limitPaise !== null).map((item) => item.category)),
    [categories],
  );
  const addableCategories = EXPENSE_CATEGORIES.filter((item) => !configuredCategories.has(item.value));

  const revealBudgetForm = () => {
    setFormOpen(true);
    // Incrementing this key also scrolls the form into view when it is already
    // open and the user chooses a different category to configure.
    setFormRevealKey((key) => key + 1);
  };

  const openCategoryBudget = (nextCategory) => {
    setEditingCategory(null);
    setCategory(nextCategory);
    setLimitInput('');
    setFormError('');
    revealBudgetForm();
  };

  const openNewBudget = () => {
    const nextCategory = addableCategories[0]?.value || EXPENSE_CATEGORIES[0].value;
    openCategoryBudget(nextCategory);
  };

  const openEditBudget = (item) => {
    setEditingCategory(item.category);
    setCategory(item.category);
    setLimitInput((item.limitPaise / 100).toFixed(2));
    setFormError('');
    revealBudgetForm();
  };

  const closeForm = () => {
    if (saving) return;
    setFormOpen(false);
    setEditingCategory(null);
    setFormError('');
  };

  const handleSave = async (event) => {
    event.preventDefault();
    const limitPaise = parseRupeesToPaise(limitInput);
    if (limitPaise === null || limitPaise <= 0) {
      setFormError('Enter a positive amount with up to two decimal places.');
      return;
    }

    setSaving(true);
    setFormError('');
    try {
      await saveBudget(category, { month, limitPaise });
      toast(`${getExpenseCategoryLabel(category)} budget saved for ${formatMonthLabel(month)}.`);
      setFormOpen(false);
      setEditingCategory(null);
      setReloadKey((key) => key + 1);
    } catch (requestError) {
      setFormError(getApiErrorMessage(requestError, 'Could not save this budget.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item) => {
    const confirmed = window.confirm(`Remove the ${getExpenseCategoryLabel(item.category)} budget for ${formatMonthLabel(month)}? Spending history will not be deleted.`);
    if (!confirmed) return;

    setDeletingCategory(item.category);
    try {
      await deleteBudget(item.category, month);
      toast(`${getExpenseCategoryLabel(item.category)} budget removed.`);
      setReloadKey((key) => key + 1);
    } catch (requestError) {
      toast(getApiErrorMessage(requestError, 'Could not remove this budget.'), 'error');
    } finally {
      setDeletingCategory('');
    }
  };

  if (loading && !budgetData) return <LoadingState label="Loading your monthly budgets…" />;

  return (
    <div className="page-stack budgets-page">
      <PageHeader
        eyebrow="PLAN YOUR MONTH"
        title="Monthly budgets"
        description="Set category limits and track progress using your personal split share from groups and non-group expenses—not the full bills you paid or group totals."
        actions={(
          <div className="budget-header-actions">
            <label className="budget-month-field">
              <CalendarDays size={16} />
              <span className="sr-only">Budget month</span>
              <span className="budget-month-label" aria-hidden="true">{formatMonthLabel(month)}</span>
              <input
                type="month"
                value={month}
                min="2000-01"
                max="2100-12"
                onChange={(event) => {
                  if (event.target.value) {
                    setMonth(event.target.value);
                    setFormOpen(false);
                  }
                }}
              />
            </label>
            <Button onClick={openNewBudget} disabled={addableCategories.length === 0}>
              <Plus size={16} /> Add budget
            </Button>
          </div>
        )}
      />

      {error ? (
        <section className="panel budgets-message-panel">
          <EmptyState
            icon={Target}
            title="Budgets unavailable"
            description={error}
            action={<Button onClick={() => setReloadKey((key) => key + 1)}>Try again</Button>}
          />
        </section>
      ) : (
        <>
          <section className="stats-grid budgets-stats-grid">
            <StatCard
              label="Your personal share"
              value={formatINRFromPaise(summary.totalPersonalSpendPaise || 0)}
              note="Across groups and non-group expenses this month"
              icon={Wallet}
              tone="mint"
            />
            <StatCard
              label="Total budget"
              value={formatINRFromPaise(summary.totalBudgetPaise || 0)}
              note={`${summary.budgetedCategoryCount || 0} categories with limits`}
              icon={PiggyBank}
              tone="blue"
            />
            <StatCard
              label="Spent against budgets"
              value={formatINRFromPaise(summary.spentAgainstBudgetsPaise || 0)}
              note="Only personal split allocations in budgeted categories"
              icon={Target}
              tone="peach"
            />
            <StatCard
              label="Remaining"
              value={summary.totalBudgetPaise > 0
                ? (summary.remainingPaise >= 0
                  ? formatINRFromPaise(summary.remainingPaise)
                  : `Over by ${formatINRFromPaise(Math.abs(summary.remainingPaise))}`)
                : '—'}
              note={summary.overBudgetCount > 0
                ? `${summary.overBudgetCount} ${summary.overBudgetCount === 1 ? 'category is' : 'categories are'} over by ${formatINRFromPaise(summary.overBudgetPaise || 0)} in total`
                : 'Unused limits across budgeted categories'}
              icon={AlertTriangle}
              tone={summary.overBudgetCount > 0 ? 'peach' : 'lilac'}
            />
          </section>

          {formOpen && (
            <section className="panel budget-editor-panel" ref={budgetEditorRef}>
              <div className="budget-editor-heading">
                <div>
                  <span className="eyebrow">{editingCategory ? 'UPDATE CATEGORY LIMIT' : 'CREATE CATEGORY LIMIT'}</span>
                  <h2>{editingCategory ? 'Edit budget' : 'Set a monthly budget'}</h2>
                  <p>{formatMonthLabel(month)} · personal spending only</p>
                </div>
                <button type="button" className="icon-button" onClick={closeForm} aria-label="Close budget form">×</button>
              </div>
              <form className="budget-editor-form" onSubmit={handleSave}>
                <label className="budget-form-field">
                  <span>Category</span>
                  <select
                    value={category}
                    disabled={Boolean(editingCategory)}
                    onChange={(event) => setCategory(event.target.value)}
                    required
                  >
                    {(editingCategory ? EXPENSE_CATEGORIES : EXPENSE_CATEGORIES.filter((item) => !configuredCategories.has(item.value)))
                      .map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                </label>
                <label className="budget-form-field">
                  <span>Monthly limit (₹)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="e.g. 5000.00"
                    value={limitInput}
                    onChange={(event) => setLimitInput(event.target.value)}
                    maxLength={16}
                    required
                  />
                </label>
                <div className="budget-editor-actions">
                  <Button type="submit" loading={saving}>Save budget</Button>
                  <Button type="button" variant="secondary" onClick={closeForm} disabled={saving}>Cancel</Button>
                </div>
              </form>
              {formError && <p className="budget-form-error" role="alert">{formError}</p>}
            </section>
          )}

          <section className="panel budgets-list-panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">CATEGORY PROGRESS</span>
                <h2>{formatMonthLabel(month)} budgets</h2>
                <p>Progress is calculated from your share of active group and non-group expenses. Full bills paid and settlements are not counted as your personal spending.</p>
              </div>
              <span className="panel-icon"><Target size={18} /></span>
            </div>

            {categories.length === 0 ? (
              <EmptyState
                icon={PiggyBank}
                title="No budgets or spending yet"
                description="Create a category limit to start tracking your personal monthly spending. You can add budgets even before expenses are recorded."
                action={<Button onClick={openNewBudget} disabled={addableCategories.length === 0}><Plus size={15} /> Set your first budget</Button>}
              />
            ) : (
              <div className="budget-category-list">
                {categories.map((item) => {
                  const isBudgeted = item.limitPaise !== null;
                  const progress = isBudgeted ? Math.max(0, Number(item.progressPercent || 0)) : 0;
                  const fillWidth = isBudgeted ? Math.min(100, progress) : 0;
                  const status = statusCopy(item);
                  return (
                    <article className="budget-category-row" key={item.category}>
                      <div className="budget-category-topline">
                        <div className="budget-category-title">
                          <strong>{getExpenseCategoryLabel(item.category)}</strong>
                          <span>{item.expenseCount} {item.expenseCount === 1 ? 'expense' : 'expenses'} · {status.label}</span>
                        </div>
                        <div className="budget-category-actions">
                          {isBudgeted ? (
                            <>
                              <button type="button" className="budget-icon-action" onClick={() => openEditBudget(item)} title="Edit budget" aria-label={`Edit ${getExpenseCategoryLabel(item.category)} budget`}>
                                <Pencil size={14} />
                              </button>
                              <button type="button" className="budget-icon-action budget-icon-danger" onClick={() => handleDelete(item)} disabled={deletingCategory === item.category} title="Remove budget" aria-label={`Remove ${getExpenseCategoryLabel(item.category)} budget`}>
                                <Trash2 size={14} />
                              </button>
                            </>
                          ) : (
                            <Button size="sm" variant="secondary" onClick={() => openCategoryBudget(item.category)}>Set limit</Button>
                          )}
                        </div>
                      </div>
                      <div className="budget-category-values">
                        <strong>{formatINRFromPaise(item.spentPaise)}</strong>
                        <span>{isBudgeted ? `of ${formatINRFromPaise(item.limitPaise)}` : 'personal share spent'}</span>
                        {isBudgeted && <b>{progress.toFixed(progress % 1 ? 1 : 0)}%</b>}
                      </div>
                      {isBudgeted ? (
                        <div className={`budget-progress-track budget-progress-${status.tone}`} role="img" aria-label={`${getExpenseCategoryLabel(item.category)}: ${formatINRFromPaise(item.spentPaise)} spent of ${formatINRFromPaise(item.limitPaise)}, ${progress.toFixed(1)} percent`}>
                          <span style={{ width: `${fillWidth}%` }} />
                        </div>
                      ) : (
                        <div className="budget-unset-track"><span /></div>
                      )}
                      {isBudgeted && item.remainingPaise < 0 && (
                        <p className="budget-overrun-note">You are {formatINRFromPaise(Math.abs(item.remainingPaise))} over this category limit.</p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <p className="budget-footnote">
            Budget progress uses your allocated share from active expenses recorded in {formatMonthLabel(month)} (India Standard Time). Reversed and deleted expenses are excluded; a corrected expense counts only through its active replacement. Settlements and the amount you paid on behalf of others are not counted as personal spending.
          </p>
        </>
      )}
      {loading && budgetData && <div className="analytics-refresh-note">Updating budget progress…</div>}
    </div>
  );
}
