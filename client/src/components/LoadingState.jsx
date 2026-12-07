import { LoaderCircle } from 'lucide-react';

export default function LoadingState({ label = 'Loading your workspace…' }) {
  return (
    <div className="loading-state">
      <LoaderCircle className="spin" size={24} />
      <span>{label}</span>
    </div>
  );
}
