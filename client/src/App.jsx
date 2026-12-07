import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import AppLayout from './layouts/AppLayout';
import ProtectedRoute, { GuestRoute } from './routes/ProtectedRoute';
import AdminRoute from './routes/AdminRoute';
import LoadingState from './components/LoadingState';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage'));
const VerificationPendingPage = lazy(() => import('./pages/VerificationPendingPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));
const InvitePage = lazy(() => import('./pages/InvitePage'));
const JoinLinkPage = lazy(() => import('./pages/JoinLinkPage'));
const InvitationsPage = lazy(() => import('./pages/InvitationsPage'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const BudgetsPage = lazy(() => import('./pages/BudgetsPage'));
const DirectExpensesPage = lazy(() => import('./pages/DirectExpensesPage'));
const NewDirectExpensePage = lazy(() => import('./pages/NewDirectExpensePage'));
const DirectPersonPage = lazy(() => import('./pages/DirectPersonPage'));
const CorrectDirectExpensePage = lazy(() => import('./pages/CorrectDirectExpensePage'));
const GroupsPage = lazy(() => import('./pages/GroupsPage'));
const GroupDetailPage = lazy(() => import('./pages/GroupDetailPage'));
const GroupActivityPage = lazy(() => import('./pages/GroupActivityPage'));
const NewExpensePage = lazy(() => import('./pages/NewExpensePage'));
const ExpenseDetailPage = lazy(() => import('./pages/ExpenseDetailPage'));
const SettlementsPage = lazy(() => import('./pages/SettlementsPage'));
const AdminDashboardPage = lazy(() => import('./pages/AdminDashboardPage'));
const AdminUsersPage = lazy(() => import('./pages/AdminUsersPage'));

export default function App() {
  return (
    <Suspense fallback={<LoadingState label="Loading LedgerLoop…" />}>
      <Routes>
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/verify-email/pending" element={<VerificationPendingPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route element={<GuestRoute />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Route>

        {/* Invitation links are public previews and must survive auth redirects. */}
        <Route path="/invite/:token" element={<InvitePage />} />
        <Route path="/join/:token" element={<JoinLinkPage />} />

        <Route element={<ProtectedRoute />}>
          <Route element={<AppLayout />}>
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/budgets" element={<BudgetsPage />} />
            <Route path="/direct-expenses" element={<DirectExpensesPage />} />
            <Route path="/direct-expenses/new" element={<NewDirectExpensePage />} />
            <Route path="/direct-expenses/new/:otherUserId" element={<NewDirectExpensePage />} />
            <Route path="/direct-expenses/ledger/:ledgerSlug/expenses/:expenseId/correct" element={<CorrectDirectExpensePage />} />
            <Route path="/direct-expenses/:otherUserId/expenses/:expenseId/correct" element={<CorrectDirectExpensePage />} />
            <Route path="/direct-expenses/ledger/:ledgerSlug" element={<DirectPersonPage />} />
            <Route path="/direct-expenses/:otherUserId" element={<DirectPersonPage />} />
            <Route path="/invitations" element={<InvitationsPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/groups" element={<GroupsPage />} />
            <Route path="/groups/:groupId" element={<GroupDetailPage />} />
            <Route path="/groups/:groupId/activity" element={<GroupActivityPage />} />
            <Route path="/groups/:groupId/expenses/new" element={<NewExpensePage />} />
            <Route path="/groups/:groupId/expenses/:expenseId" element={<ExpenseDetailPage />} />
            <Route path="/groups/:groupId/settlements" element={<SettlementsPage />} />
            <Route element={<AdminRoute />}>
              <Route path="/admin" element={<AdminDashboardPage />} />
              <Route path="/admin/users" element={<AdminUsersPage />} />
            </Route>
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </Suspense>
  );
}
