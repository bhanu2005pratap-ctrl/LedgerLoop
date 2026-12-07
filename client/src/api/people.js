import { api } from './client';

export async function searchPeople(query) {
  const { data } = await api.get('/people/search', { params: { q: query } });
  return data.data.people || [];
}
