import { useEffect, useState } from 'react';
import { ArrowLeft, Search, ShieldCheck, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import LoadingState from '../components/LoadingState';
import { fetchAdminUsers } from '../api/admin';
import { getApiErrorMessage } from '../api/client';
import { formatShortDate } from '../utils/money';
import './AdminPages.css';

export default function AdminUsersPage() {
  const [query, setQuery] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [verification, setVerification] = useState('all');
  const [role, setRole] = useState('all');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ users: [], pagination: { page: 1, pages: 1, total: 0 } });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchAdminUsers({ page, limit: 20, q: searchQuery, verification, role })
      .then((result) => { if (active) setData(result); })
      .catch((requestError) => { if (active) setError(getApiErrorMessage(requestError, 'Could not load users.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, searchQuery, verification, role]);

  return (
    <div className="page-stack admin-page">
      <PageHeader eyebrow="SYSTEM ADMINISTRATION" title="User directory" description="Search registered LedgerLoop accounts and check verification status." actions={<Link to="/admin" className="button button-secondary"><ArrowLeft size={15} /> Admin overview</Link>} />
      <section className="panel admin-users-panel">
        <div className="admin-user-filters">
          <label className="admin-search"><Search size={17} /><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Search name or email…" aria-label="Search users" /></label>
          <select className="text-input admin-filter-select" value={verification} onChange={(event) => { setVerification(event.target.value); setPage(1); }} aria-label="Filter verification status">
            <option value="all">All accounts</option><option value="verified">Verified</option><option value="unverified">Unverified</option>
          </select>
          <select className="text-input admin-filter-select" value={role} onChange={(event) => { setRole(event.target.value); setPage(1); }} aria-label="Filter role">
            <option value="all">All roles</option><option value="user">Users</option><option value="admin">Admins</option>
          </select>
        </div>
        {error && <div className="inline-alert" role="alert">{error}</div>}
        {loading ? <LoadingState label="Loading user directory…" /> : data.users.length === 0 ? (
          <div className="empty-state"><div className="empty-icon"><Users size={22} /></div><h3>No matching accounts</h3><p>Try another name, email or filter.</p></div>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>User</th><th>Verification</th><th>Role</th><th>Joined</th></tr></thead>
              <tbody>{data.users.map((person) => (
                <tr key={person._id}>
                  <td><strong>{person.name}</strong><span>{person.email}</span></td>
                  <td><span className={`admin-status ${person.emailVerified ? 'is-verified' : 'is-pending'}`}>{person.emailVerified ? 'Verified' : 'Unverified'}</span></td>
                  <td>{person.role === 'admin' ? <span className="admin-role"><ShieldCheck size={13} /> Admin</span> : 'User'}</td>
                  <td>{formatShortDate(person.createdAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <div className="admin-pagination">
          <span>Showing {data.users.length} of {data.pagination.total} accounts</span>
          <div><button className="button button-secondary button-sm" type="button" disabled={page <= 1 || loading} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</button><span>Page {data.pagination.page} of {Math.max(1, data.pagination.pages)}</span><button className="button button-secondary button-sm" type="button" disabled={page >= data.pagination.pages || loading} onClick={() => setPage((current) => current + 1)}>Next</button></div>
        </div>
      </section>
    </div>
  );
}
