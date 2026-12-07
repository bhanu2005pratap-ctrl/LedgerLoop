export function hasAppliedExpenseFilters(filters = {}) {
  const hasCriteria = [
    filters.q,
    filters.paidBy,
    filters.participant,
    filters.category,
    filters.status,
    filters.dateFrom,
    filters.dateTo,
    filters.minAmount,
    filters.maxAmount,
    filters.minAmountPaise,
    filters.maxAmountPaise,
  ].some((value) => String(value ?? '').trim() !== '');

  // Newest-first is the default ordering, so it should not make the initial
  // unfiltered expense list look like a search has been performed.
  const hasNonDefaultSort = Boolean(filters.sort && filters.sort !== 'newest');

  return hasCriteria || hasNonDefaultSort;
}
