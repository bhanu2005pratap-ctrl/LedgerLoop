import { api } from './client';
import { createIdempotencyKey } from './finance';

export function getDirectLedgerSlug(participantIds) {
  return [...new Set((participantIds || []).map(String))].sort().join('.');
}

export async function fetchDirectPeople() {
  const { data } = await api.get('/direct/people');
  return data.data.ledgers || [];
}

export async function fetchDirectPerson(otherUserId, params = {}) {
  const { data } = await api.get(`/direct/${otherUserId}`, { params });
  return data.data;
}

export async function fetchDirectLedger(ledgerSlug, params = {}) {
  const { data } = await api.get(`/direct/ledger/${encodeURIComponent(ledgerSlug)}`, { params });
  return data.data;
}

export async function fetchDirectPersonExpenses(otherUserId, params = {}) {
  const { data } = await api.get(`/direct/${otherUserId}/expenses`, { params });
  return data.data;
}

export async function fetchDirectLedgerExpenses(ledgerSlug, params = {}) {
  const { data } = await api.get(`/direct/ledger/${encodeURIComponent(ledgerSlug)}/expenses`, { params });
  return data.data;
}

export async function fetchDirectExpenseDescriptionSuggestions({ ledgerSlug, otherUserId }, params = {}) {
  const path = ledgerSlug
    ? `/direct/ledger/${encodeURIComponent(ledgerSlug)}/expenses/suggestions`
    : `/direct/${otherUserId}/expenses/suggestions`;
  const { data } = await api.get(path, { params });
  return data.data.suggestions || [];
}

export async function createDirectExpense(payload, idempotencyKey) {
  const { data } = await api.post('/direct/expenses', payload, {
    headers: { 'Idempotency-Key': idempotencyKey || createIdempotencyKey('direct-expense') },
  });
  return data.data.expense;
}

export async function createDirectSettlement(ledgerSlug, toMemberId, amountPaise) {
  const { data } = await api.post(`/direct/ledger/${encodeURIComponent(ledgerSlug)}/settlements`, { toMemberId, amountPaise }, {
    headers: { 'Idempotency-Key': createIdempotencyKey('direct-settlement') },
  });
  return data.data.settlement;
}

export async function deleteDirectExpense(ledgerSlug, expenseId, reason = '') {
  const { data } = await api.post(`/direct/ledger/${encodeURIComponent(ledgerSlug)}/expenses/${expenseId}/delete`, { reason }, {
    headers: { 'Idempotency-Key': createIdempotencyKey('direct-expense-deletion') },
  });
  return data.data.deletion;
}

export async function reverseDirectExpense(ledgerSlug, expenseId, reason) {
  const { data } = await api.post(`/direct/ledger/${encodeURIComponent(ledgerSlug)}/expenses/${expenseId}/reverse`, { reason }, {
    headers: { 'Idempotency-Key': createIdempotencyKey('direct-expense-reversal') },
  });
  return data.data.reversal;
}

export async function updateDirectExpenseCategory(ledgerSlug, expenseId, category) {
  const { data } = await api.patch(`/direct/ledger/${encodeURIComponent(ledgerSlug)}/expenses/${expenseId}/category`, { category });
  return data.data.expense;
}

export async function correctDirectExpense(ledgerSlug, expenseId, payload, { legacyPair = false } = {}) {
  const basePath = legacyPair
    ? `/direct/${encodeURIComponent(ledgerSlug)}`
    : `/direct/ledger/${encodeURIComponent(ledgerSlug)}`;
  const { data } = await api.post(`${basePath}/expenses/${expenseId}/correct`, payload, {
    headers: { 'Idempotency-Key': createIdempotencyKey('direct-expense-correction') },
  });
  return data.data;
}
