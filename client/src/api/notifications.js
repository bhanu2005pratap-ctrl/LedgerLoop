import { api } from './client';

export async function fetchMyNotifications(limit = 50) {
  const { data } = await api.get('/notifications', { params: { limit } });
  return data.data;
}

export async function markNotificationRead(notificationId) {
  const { data } = await api.patch(`/notifications/${notificationId}/read`);
  return data.data;
}

export async function markAllNotificationsRead() {
  const { data } = await api.patch('/notifications/read-all');
  return data.data;
}

export function notifyNotificationsUpdated() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('ledgerloop:notifications-updated'));
  }
}
