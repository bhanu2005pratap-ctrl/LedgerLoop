import { useEffect, useState } from 'react';
import { ArrowRight, Plus, Search, UsersRound, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { fetchDirectPeople } from '../api/directExpenses';
import { searchPeople } from '../api/people';
import { getApiErrorMessage } from '../api/client';
import Avatar from '../components/Avatar';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import LoadingState from '../components/LoadingState';
import PageHeader from '../components/PageHeader';
import { formatINRFromPaise, formatShortDate } from '../utils/money';
import './DirectExpensesPage.css';

function balanceLabel(balancePaise) {
  if (balancePaise > 0) return { title: `You are owed ${formatINRFromPaise(balancePaise)}`, tone: 'positive' };
  if (balancePaise < 0) return { title: `You owe ${formatINRFromPaise(Math.abs(balancePaise))}`, tone: 'negative' };
  return { title: 'Settled up', tone: 'neutral' };
}

export default function DirectExpensesPage() {
  const [ledgers, setLedgers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');

  useEffect(() => {
    let active = true;
    fetchDirectPeople()
      .then((items) => { if (active) setLedgers(items); })
      .catch((error) => { if (active) setLoadError(getApiErrorMessage(error, 'Could not load Non-Group Expenses.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const normalized = query.trim();
    if (normalized.length < 2) { setResults([]); setSearchError(''); setSearching(false); return undefined; }
    let active = true;
    setResults([]);
    const timeoutId = window.setTimeout(async () => {
      setSearching(true); setSearchError('');
      try {
        const matches = await searchPeople(normalized);
        if (active) setResults(matches);
      } catch (error) {
        if (active) { setResults([]); setSearchError(getApiErrorMessage(error, 'People search is temporarily unavailable.')); }
      } finally { if (active) setSearching(false); }
    }, 300);
    return () => { active = false; window.clearTimeout(timeoutId); };
  }, [query]);

  if (loading) return <LoadingState label="Loading Non-Group Expenses…" />;

  return (
    <div className="page-stack direct-expenses-page">
      <PageHeader eyebrow="PERSONAL SHARING" title="Non-Group Expenses" description="Share expenses with any set of people without creating a group. Each exact participant set has its own independent ledger." actions={<Link className="button button-primary" to="/direct-expenses/new"><Plus size={16} /> Add expense</Link>} />
      {loadError && <div className="inline-alert" role="alert">{loadError}</div>}

      <section className="panel direct-search-panel">
        <div className="panel-heading"><div><span className="eyebrow">FIND PEOPLE</span><h2>Who are you sharing with?</h2><p>Search by display name, then add one or more people to an expense. Only verified users appear.</p></div><span className="panel-icon"><Search size={18} /></span></div>
        <div className="direct-search-field"><Search size={18} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a name, e.g. Bhanu Pratap" maxLength={80} aria-label="Search people by display name" />{query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search">×</button>}</div>
        {query.trim().length > 0 && query.trim().length < 2 && <p className="direct-search-hint">Enter at least two characters.</p>}
        {searchError && <div className="inline-alert" role="alert">{searchError}</div>}
        {query.trim().length >= 2 && <div className="direct-search-results" aria-live="polite">{searching ? <p className="direct-search-state">Searching people…</p> : results.length === 0 ? <p className="direct-search-state">No verified users found for “{query.trim()}”.</p> : results.map((person) => <div className="direct-person-result" key={person._id}><Avatar name={person.name} size="md" /><div className="direct-person-result-copy"><strong>{person.name}</strong><span>Verified LedgerLoop user</span></div><Link className="button button-primary button-sm" to="/direct-expenses/new" state={{ selectedPeople: [person] }}>Add to expense <ArrowRight size={15} /></Link></div>)}</div>}
      </section>

      <section className="panel direct-people-panel">
        <div className="panel-heading"><div><span className="eyebrow">YOUR NON-GROUP LEDGERS</span><h2>Participant sets</h2><p>Each row is an independent ledger. Similar or overlapping participant sets are not combined.</p></div><span className="panel-icon"><UsersRound size={18} /></span></div>
        {ledgers.length === 0 ? <EmptyState icon={UsersRound} title="No non-group expenses yet" description="Search for people above or add an expense to start tracking shared costs. You don't need to create a group." action={<Link className="button button-primary button-sm" to="/direct-expenses/new">Add an expense</Link>} /> : (
          <div className="direct-people-list">
            {ledgers.map((entry) => {
              const balance = balanceLabel(Number(entry.currentBalancePaise || 0));
              return <Link className="direct-person-card direct-ledger-card" to={`/direct-expenses/ledger/${entry.ledgerSlug}`} key={entry.ledgerSlug}>
                <div className="direct-ledger-avatar-stack">{entry.participants.slice(0, 3).map((person) => <Avatar name={person.name} size="md" key={person._id} />)}{entry.participants.length > 3 && <span className="direct-ledger-extra">+{entry.participants.length - 3}</span>}</div>
                <div className="direct-person-card-copy"><strong>{entry.participants.map((person) => person.name).join(', ')}</strong><span>{entry.participants.length} participants · Last activity {formatShortDate(entry.lastActivityAt)}</span></div>
                <div className={`direct-person-balance direct-balance-${balance.tone}`}><strong>{balance.title}</strong><span>View ledger</span></div>
                <ArrowRight className="direct-person-arrow" size={17} />
              </Link>;
            })}
          </div>
        )}
      </section>
      <div className="direct-expense-footnote"><Wallet size={15} /><span>Non-Group Expenses never create a group or change group balances. Payments are recorded confirmations, not money transfers.</span></div>
    </div>
  );
}
