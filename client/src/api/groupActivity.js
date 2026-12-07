import { api } from './client';

export async function fetchGroupActivity(groupId, { limit = 20, cursor } = {}) {
  const params = { limit };
  if (cursor) params.cursor = cursor;
  const { data } = await api.get(`/groups/${groupId}/activity`, { params });
  return data.data;
}
