import { api } from './client';

export async function fetchGroups() {
  const { data } = await api.get('/groups');
  return data.data.groups;
}

export async function fetchGroup(groupId) {
  const { data } = await api.get(`/groups/${groupId}`);
  return data.data.group;
}

export async function createGroup(payload) {
  const { data } = await api.post('/groups', payload);
  return data.data.group;
}


export async function leaveGroup(groupId, payload = {}) {
  const { data } = await api.post(`/groups/${groupId}/leave`, payload);
  return data.data.group;
}

export async function updateGroup(groupId, payload) {
  const { data } = await api.patch(`/groups/${groupId}`, payload);
  return data.data.group;
}
