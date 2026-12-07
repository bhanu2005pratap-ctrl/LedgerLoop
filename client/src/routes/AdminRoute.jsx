import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import LoadingState from '../components/LoadingState';

export default function AdminRoute() {
  const { user, loading } = useAuth();
  if (loading) return <LoadingState label="Checking administrator access…" />;
  if (!user || user.role !== 'admin') return <Navigate to="/dashboard" replace />;
  return <Outlet />;
}
