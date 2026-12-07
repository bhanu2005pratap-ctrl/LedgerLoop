import { useEffect, useMemo, useRef, useState } from 'react';
import { Filter, ReceiptText, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import { EXPENSE_CATEGORIES } from '../utils/expenseCategories';
import { parseRupeesToPaise } from '../utils/money';
import Button from './Button';
import './ExpenseFilters.css';

const DEFAULT_FILTERS = {
  q: '',
  paidBy: '',
  participant: '',
  category: '',
  status: '',
  dateFrom: '',
  dateTo: '',
  minAmount: '',
  maxAmount: '',
  sort: 'newest',
};

function normalizedFilters(value = {}) {
  return { ...DEFAULT_FILTERS, ...value };
}

export default function ExpenseFilters({ members = [], value, onApply, onClear, loadSuggestions, loading = false }) {
  const applied = useMemo(() => normalizedFilters(value), [value]);
  const [draft, setDraft] = useState(applied);
  const [expanded, setExpanded] = useState(false);
  const [validationError, setValidationError] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const suggestionRequestRef = useRef(0);
  const searchFocusedRef = useRef(false);
  const selectedSuggestionRef = useRef(false);

  useEffect(() => {
    setDraft(applied);
    setValidationError('');
  }, [applied]);

  useEffect(() => {
    if (selectedSuggestionRef.current) return undefined;
    const prefix = draft.q.trim();
    if (!prefix || typeof loadSuggestions !== 'function') {
      setSuggestions([]);
      setSuggestionsOpen(false);
      setSuggestionsLoading(false);
      return undefined;
    }

    const requestId = ++suggestionRequestRef.current;
    const timeoutId = setTimeout(async () => {
      setSuggestionsLoading(true);
      try {
        const result = await loadSuggestions(prefix);
        if (requestId !== suggestionRequestRef.current) return;
        const unique = [...new Set((Array.isArray(result) ? result : []).filter(Boolean))];
        setSuggestions(unique);
        setSuggestionsOpen(searchFocusedRef.current);
        setActiveSuggestionIndex(-1);
      } catch {
        if (requestId === suggestionRequestRef.current) {
          setSuggestions([]);
          setSuggestionsOpen(searchFocusedRef.current);
        }
      } finally {
        if (requestId === suggestionRequestRef.current) setSuggestionsLoading(false);
      }
    }, 220);

    return () => {
      clearTimeout(timeoutId);
      if (suggestionRequestRef.current === requestId) suggestionRequestRef.current += 1;
    };
  }, [draft.q, loadSuggestions]);

  const activeFilterCount = [
    draft.paidBy,
    draft.participant,
    draft.category,
    draft.status,
    draft.dateFrom,
    draft.dateTo,
    draft.minAmount,
    draft.maxAmount,
  ].filter(Boolean).length;

  function update(name, nextValue) {
    setDraft((current) => ({ ...current, [name]: nextValue }));
    setValidationError('');
    if (name === 'q') {
      selectedSuggestionRef.current = false;
      setSuggestions([]);
      setSuggestionsOpen(Boolean(String(nextValue).trim()));
      setActiveSuggestionIndex(-1);
    }
  }

  function submit(event) {
    event.preventDefault();
    const minAmountPaise = draft.minAmount === '' ? null : parseRupeesToPaise(draft.minAmount);
    const maxAmountPaise = draft.maxAmount === '' ? null : parseRupeesToPaise(draft.maxAmount);
    if (draft.minAmount !== '' && (minAmountPaise === null || minAmountPaise < 0)) {
      setValidationError('Enter a valid minimum amount with up to two decimal places.');
      return;
    }
    if (draft.maxAmount !== '' && (maxAmountPaise === null || maxAmountPaise < 0)) {
      setValidationError('Enter a valid maximum amount with up to two decimal places.');
      return;
    }
    if (minAmountPaise !== null && maxAmountPaise !== null && minAmountPaise > maxAmountPaise) {
      setValidationError('Maximum amount must be greater than or equal to minimum amount.');
      return;
    }
    if (draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) {
      setValidationError('End date must be on or after the start date.');
      return;
    }

    setValidationError('');
    setSuggestionsOpen(false);
    setActiveSuggestionIndex(-1);
    selectedSuggestionRef.current = true;
    onApply({
      ...draft,
      q: draft.q.trim(),
      minAmountPaise: minAmountPaise === null ? '' : String(minAmountPaise),
      maxAmountPaise: maxAmountPaise === null ? '' : String(maxAmountPaise),
    });
  }

  function selectSuggestion(description) {
    const selected = String(description);
    selectedSuggestionRef.current = true;
    setDraft((current) => ({ ...current, q: selected }));
    setSuggestions([]);
    setSuggestionsOpen(false);
    setSuggestionsLoading(false);
    setActiveSuggestionIndex(-1);
    setValidationError('');
    // Selecting an autocomplete option immediately searches for that expense
    // while preserving the filters that are already applied.
    onApply({ ...applied, q: selected });
  }

  function handleSearchKeyDown(event) {
    if (event.key === 'Escape') {
      setSuggestionsOpen(false);
      setActiveSuggestionIndex(-1);
      return;
    }
    if (!suggestionsOpen || suggestions.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveSuggestionIndex((current) => Math.min(current + 1, suggestions.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveSuggestionIndex((current) => Math.max(current - 1, 0));
    } else if (event.key === 'Enter' && activeSuggestionIndex >= 0) {
      event.preventDefault();
      selectSuggestion(suggestions[activeSuggestionIndex]);
    }
  }

  function clear() {
    setDraft(DEFAULT_FILTERS);
    setValidationError('');
    setSuggestions([]);
    setSuggestionsOpen(false);
    setActiveSuggestionIndex(-1);
    onClear();
  }

  return (
    <form className="expense-filter-shell" onSubmit={submit}>
      <div className="expense-filter-search-row">
        <div className="expense-filter-search-wrap">
          <label className="expense-filter-search" htmlFor="expense-list-search">
            <Search size={17} aria-hidden="true" />
            <input
              id="expense-list-search"
              type="search"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={suggestionsOpen}
              aria-controls="expense-description-suggestions"
              aria-activedescendant={activeSuggestionIndex >= 0 ? `expense-description-option-${activeSuggestionIndex}` : undefined}
              value={draft.q}
              onChange={(event) => update('q', event.target.value)}
              onFocus={() => {
                searchFocusedRef.current = true;
                if (draft.q.trim() && !selectedSuggestionRef.current) setSuggestionsOpen(true);
              }}
              onBlur={() => {
                searchFocusedRef.current = false;
                setSuggestionsOpen(false);
                setActiveSuggestionIndex(-1);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder="Search expenses..."
              maxLength={80}
            />
            {draft.q && <button type="button" aria-label="Clear search text" onClick={() => update('q', '')}>×</button>}
          </label>
          {suggestionsOpen && draft.q.trim() && (
            <div className="expense-search-suggestions" id="expense-description-suggestions" role="listbox" aria-label="Expense name suggestions">
              <div className="expense-search-suggestions-heading">
                <span>Expense names starting with “{draft.q.trim()}”</span>
                {suggestionsLoading && <span className="expense-search-suggestions-loading">Searching…</span>}
              </div>
              {suggestions.map((description, index) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={activeSuggestionIndex === index}
                  id={`expense-description-option-${index}`}
                  className={`expense-search-suggestion${activeSuggestionIndex === index ? ' is-active' : ''}`}
                  key={`${description}-${index}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectSuggestion(description)}
                >
                  <ReceiptText size={15} aria-hidden="true" />
                  <span>{description}</span>
                </button>
              ))}
              {suggestions.length === 12 && (
                <p className="expense-search-suggestions-note">Showing up to 12 matches. Type more to narrow the list.</p>
              )}
              {!suggestionsLoading && suggestions.length === 0 && (
                <p className="expense-search-suggestions-empty">No expense names start with “{draft.q.trim()}”. Press Enter to search all expenses and people.</p>
              )}
            </div>
          )}
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => setExpanded((current) => !current)} aria-expanded={expanded}>
          <SlidersHorizontal size={15} /> Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
        </Button>
        <Button type="submit" size="sm" loading={loading} disabled={loading}>
          <Search size={15} /> Search
        </Button>
      </div>

      {expanded && (
        <div className="expense-filter-grid">
          <label className="expense-filter-field">
            <span>Paid by</span>
            <select value={draft.paidBy} onChange={(event) => update('paidBy', event.target.value)}>
              <option value="">Anyone</option>
              {members.map((member) => <option value={member.id} key={`payer-${member.id}`}>{member.name}</option>)}
            </select>
          </label>
          <label className="expense-filter-field">
            <span>Participant</span>
            <select value={draft.participant} onChange={(event) => update('participant', event.target.value)}>
              <option value="">Anyone included</option>
              {members.map((member) => <option value={member.id} key={`participant-${member.id}`}>{member.name}</option>)}
            </select>
          </label>
          <label className="expense-filter-field">
            <span>Category</span>
            <select value={draft.category} onChange={(event) => update('category', event.target.value)}>
              <option value="">All categories</option>
              {EXPENSE_CATEGORIES.map((category) => <option value={category.value} key={category.value}>{category.label}</option>)}
            </select>
          </label>
          <label className="expense-filter-field">
            <span>Status</span>
            <select value={draft.status} onChange={(event) => update('status', event.target.value)}>
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="reversed">Reversed</option>
              <option value="deleted">Deleted</option>
            </select>
          </label>
          <label className="expense-filter-field">
            <span>From date</span>
            <input type="date" value={draft.dateFrom} onChange={(event) => update('dateFrom', event.target.value)} />
          </label>
          <label className="expense-filter-field">
            <span>To date</span>
            <input type="date" value={draft.dateTo} onChange={(event) => update('dateTo', event.target.value)} />
          </label>
          <label className="expense-filter-field">
            <span>Minimum amount (₹)</span>
            <input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={draft.minAmount} onChange={(event) => update('minAmount', event.target.value)} />
          </label>
          <label className="expense-filter-field">
            <span>Maximum amount (₹)</span>
            <input type="number" min="0" step="0.01" inputMode="decimal" placeholder="No limit" value={draft.maxAmount} onChange={(event) => update('maxAmount', event.target.value)} />
          </label>
          <label className="expense-filter-field expense-filter-sort">
            <span>Sort by</span>
            <select value={draft.sort} onChange={(event) => update('sort', event.target.value)}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="highest">Amount: high to low</option>
              <option value="lowest">Amount: low to high</option>
            </select>
          </label>
          <div className="expense-filter-actions">
            <Button type="button" variant="ghost" size="sm" onClick={clear} disabled={loading}><RotateCcw size={14} /> Clear all</Button>
            <Button type="submit" size="sm" loading={loading} disabled={loading}><Filter size={14} /> Apply filters</Button>
          </div>
        </div>
      )}
      {validationError && <p className="expense-filter-error" role="alert">{validationError}</p>}
    </form>
  );
}
