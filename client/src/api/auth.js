import { api } from './client';

export async function loginRequest(payload) {
  const { data } = await api.post('/auth/login', payload);
  return data.data;
}

export async function registerRequest(payload) {
  const { data } = await api.post('/auth/register', payload);
  return data.data;
}

export async function getCurrentUser() {
  const { data } = await api.get('/auth/me');
  return data.data.user;
}

export async function verifyEmailRequest(token) {
  const { data } = await api.post('/auth/verify-email', { token });
  return data.data;
}

export async function resendVerificationRequest(payload) {
  const { data } = await api.post('/auth/resend-verification', payload);
  return data;
}

export async function forgotPasswordRequest(payload) {
  const { data } = await api.post('/auth/forgot-password', payload);
  return data;
}

export async function resetPasswordRequest(payload) {
  const { data } = await api.post('/auth/reset-password', payload);
  return data;
}
