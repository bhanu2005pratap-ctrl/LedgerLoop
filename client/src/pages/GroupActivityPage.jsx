import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, History } from 'lucide-react';
import { fetchGroup } from '../api/groups';
import { getApiErrorMessage } from '../api/client';
import PageHeader from '../components/PageHeader';
import LoadingState from '../components/LoadingState';
import GroupActivityFeed from '../components/GroupActivityFeed';

export default function GroupActivityPage() {
  const { groupId } = useParams();
  const [group, setGroup] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchGroup(groupId)
      .then((result) => { if (active) setGroup(result); })
      .catch((requestError) => { if (active) setError(getApiErrorMessage(requestError, 'Unable to open this group activity.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [groupId]);

  if (loading) return <LoadingState label="Loading group activity…" />;
  if (error || !group) return <div className="page-stack"><Link to={`/groups/${groupId}`} className="back-link"><ArrowLeft size={16} /> Back to group</Link><div className="inline-alert" role="alert">{error || 'Group not found.'}</div></div>;

  return (
    <div className="page-stack page-stack-narrow group-activity-page">
      <Link to={`/groups/${groupId}`} className="back-link"><ArrowLeft size={16} /> Back to {group.name}</Link>
      <PageHeader eyebrow="GROUP HISTORY" title="Activity timeline" description={`A shared history of expenses, settlements and membership changes in ${group.name}.`} />
      <section className="panel group-activity-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">THE GROUP STORY</span><h2>All activity</h2><p>Newest events appear first. New activity is recorded automatically.</p></div>
          <span className="panel-icon"><History size={18} /></span>
        </div>
        <GroupActivityFeed groupId={groupId} limit={20} />
      </section>
    </div>
  );
}
