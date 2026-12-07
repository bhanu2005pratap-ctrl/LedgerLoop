export const EXPENSE_CATEGORIES = [
  { value: 'food', label: 'Food & dining' },
  { value: 'grocery', label: 'Grocery' },
  { value: 'travel', label: 'Travel' },
  { value: 'transport', label: 'Transport' },
  { value: 'shopping', label: 'Shopping' },
  { value: 'accommodation', label: 'Accommodation' },
  { value: 'entertainment', label: 'Entertainment' },
  { value: 'utilities', label: 'Utilities' },
  { value: 'healthcare', label: 'Healthcare' },
  { value: 'other', label: 'Other' },
  { value: 'uncategorized', label: 'Uncategorized' },
];

export const EXPENSE_CATEGORY_LABELS = Object.fromEntries(
  EXPENSE_CATEGORIES.map(({ value, label }) => [value, label]),
);

export function getExpenseCategoryLabel(category) {
  return EXPENSE_CATEGORY_LABELS[category] || 'Uncategorized';
}
