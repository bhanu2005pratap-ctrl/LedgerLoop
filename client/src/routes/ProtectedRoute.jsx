import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import LoadingState from '../components/LoadingState';

function safeDestination(from) {
  if (!from?.pathname || typeof from.pathname !== 'string' || !from.pathname.startsWith('/')) {
    return '/dashboard';
  }

  return {
    pathname: from.pathname,
    search: typeof from.search === 'string' ? from.search : '',
    hash: typeof from.hash === 'string' ? from.hash : '',
  };
}

export default function ProtectedRoute() {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();

  if (loading) return <LoadingState label="Restoring your secure session…" />;
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: location }} />;
  return <Outlet />;
}

export function GuestRoute() {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();

  if (loading) return <LoadingState label="Loading LedgerLoop…" />;

  // Preserve the route that sent a user to login/register. This also handles
  // the auth-state update racing the submit handler's explicit navigate().
  if (isAuthenticated) {
    return <Navigate to={safeDestination(location.state?.from)} replace />;
  }

  return <Outlet />;
}
