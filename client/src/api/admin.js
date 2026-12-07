import { api } from './client';

export async function fetchAdminOverview() {
  const { data } = await api.get('/admin/overview');
  return data.data;
}

export async function fetchAdminUsers(params = {}) {
  const { data } = await api.get('/admin/users', { params });
  return data.data;
}
