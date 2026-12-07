import { api } from './client';

export async function createGroupInvitation(groupId, email) {
  const { data } = await api.post(`/groups/${groupId}/invitations`, { email });
  return data.data;
}

export async function fetchGroupInvitations(groupId) {
  const { data } = await api.get(`/groups/${groupId}/invitations`);
  return data.data.invitations;
}

export async function resendGroupInvitation(groupId, invitationId) {
  const { data } = await api.post(`/groups/${groupId}/invitations/${invitationId}/resend`);
  return data.data;
}

export async function revokeGroupInvitation(groupId, invitationId) {
  const { data } = await api.post(`/groups/${groupId}/invitations/${invitationId}/revoke`);
  return data.data.invitation;
}

export async function removeGroupMember(groupId, userId) {
  const { data } = await api.post(`/groups/${groupId}/members/${userId}/remove`);
  return data.data.group;
}

export async function previewInvitation(token) {
  const { data } = await api.get(`/invitations/${encodeURIComponent(token)}`);
  return data.data.invitation;
}

export async function acceptInvitation(token) {
  const { data } = await api.post(`/invitations/${encodeURIComponent(token)}/accept`);
  return data.data;
}

export async function declineInvitation(token) {
  const { data } = await api.post(`/invitations/${encodeURIComponent(token)}/decline`);
  return data.data.invitation;
}


// Invitations addressed to the signed-in account/email appear in its inbox.
export async function fetchMyInvitations() {
  const { data } = await api.get('/invitations/mine');
  return data.data.invitations;
}

export async function acceptMyInvitation(invitationId) {
  const { data } = await api.post(`/invitations/mine/${invitationId}/accept`);
  return data.data;
}

export async function declineMyInvitation(invitationId) {
  const { data } = await api.post(`/invitations/mine/${invitationId}/decline`);
  return data.data.invitation;
}

// Owner-generated reusable group link. Creating a new one rotates the old link.
export async function createGroupJoinLink(groupId) {
  const { data } = await api.post(`/groups/${groupId}/join-links`);
  return data.data;
}

export async function revokeGroupJoinLink(groupId, joinLinkId) {
  const { data } = await api.post(`/groups/${groupId}/join-links/${joinLinkId}/revoke`);
  return data.data.joinLink;
}

export async function previewGroupJoinLink(token) {
  const { data } = await api.get(`/invitations/join-links/${encodeURIComponent(token)}`);
  return data.data.joinLink;
}

export async function acceptGroupJoinLink(token) {
  const { data } = await api.post(`/invitations/join-links/${encodeURIComponent(token)}/accept`);
  return data.data;
}
