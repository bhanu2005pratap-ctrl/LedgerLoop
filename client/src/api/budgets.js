import { api } from './client';

export async function fetchBudgets(month) {
  const { data } = await api.get('/budgets', { params: { month } });
  return data.data;
}

export async function saveBudget(category, payload) {
  const { data } = await api.put(`/budgets/${encodeURIComponent(category)}`, payload);
  return data.data.budget;
}

export async function deleteBudget(category, month) {
  const { data } = await api.delete(`/budgets/${encodeURIComponent(category)}`, {
    params: { month },
  });
  return data.data;
}
