import { api } from './client';

export async function fetchExpenses(groupId, params = {}) {
  const { data } = await api.get(`/groups/${groupId}/expenses`, {
    params: { page: 1, limit: 100, ...params },
  });
  return data.data;
}

export async function fetchExpenseDescriptionSuggestions(groupId, params = {}) {
  const { data } = await api.get(`/groups/${groupId}/expenses/suggestions`, { params });
  return data.data.suggestions || [];
}

/**
 * Fetch a single expense using the backend's existing paginated list endpoint.
 * This avoids adding a new backend route. Pagination is followed for older
 * expenses that are not on the first page.
 */
export async function fetchExpense(groupId, expenseId) {
  let page = 1;
  let totalPages = 1;

  do {
    const result = await fetchExpenses(groupId, { page, limit: 100 });
    const expense = (result.expenses || []).find(
      (item) => String(item._id) === String(expenseId),
    );

    if (expense) return expense;

    totalPages = Math.max(1, Number(result.pagination?.pages) || 1);
    page += 1;
  } while (page <= totalPages);

  return null;
}

export async function createExpense(groupId, payload) {
  const { data } = await api.post(`/groups/${groupId}/expenses`, payload, {
    headers: { 'Idempotency-Key': createIdempotencyKey('expense') },
  });
  return data.data.expense;
}

export async function correctExpense(groupId, expenseId, payload, idempotencyKey) {
  const { data } = await api.post(
    `/groups/${groupId}/expenses/${expenseId}/correct`,
    payload,
    {
      headers: {
        'Idempotency-Key': idempotencyKey || createIdempotencyKey('correction'),
      },
    },
  );
  return data.data;
}

export async function fetchBalances(groupId) {
  const { data } = await api.get(`/groups/${groupId}/balances`);
  return data.data.balances;
}

export async function fetchSettlementSuggestions(groupId) {
  const { data } = await api.get(`/groups/${groupId}/settlements/suggestions`);
  return {
    suggestions: data.data.suggestions || [],
    paymentsToMake: data.data.paymentsToMake || [],
  };
}

export async function fetchSettlements(groupId) {
  const { data } = await api.get(`/groups/${groupId}/settlements`);
  return data.data.settlements;
}

export async function createSettlement(groupId, payload) {
  const { data } = await api.post(`/groups/${groupId}/settlements`, payload, {
    headers: { 'Idempotency-Key': createIdempotencyKey('settlement') },
  });
  return data.data.settlement;
}

export async function deleteExpense(groupId, expenseId, idempotencyKey) {
  const { data } = await api.post(
    `/groups/${groupId}/expenses/${expenseId}/delete`,
    {},
    {
      headers: {
        'Idempotency-Key': idempotencyKey || createIdempotencyKey('expense-deletion'),
      },
    },
  );
  return data.data.deletion;
}

export async function reverseExpense(groupId, expenseId, reason) {
  const { data } = await api.post(
    `/groups/${groupId}/expenses/${expenseId}/reverse`,
    { reason },
    { headers: { 'Idempotency-Key': createIdempotencyKey('reversal') } },
  );
  return data.data.reversal;
}

export function createIdempotencyKey(prefix) {
  const suffix = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${suffix}`;
}


export async function updateExpenseCategory(groupId, expenseId, category) {
  const { data } = await api.patch(
    `/groups/${groupId}/expenses/${expenseId}/category`,
    { category },
  );
  return data.data.expense;
}

export async function fetchAnalytics(range = '6m') {
  const { data } = await api.get('/analytics', { params: { range } });
  return data.data;
}
