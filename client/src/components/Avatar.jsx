import { getInitials } from '../utils/money';

const palette = ['avatar-mint', 'avatar-lilac', 'avatar-peach', 'avatar-blue', 'avatar-rose'];

export default function Avatar({ name, size = 'md', className = '' }) {
  const seed = String(name || 'User').split('').reduce((total, char) => total + char.charCodeAt(0), 0);
  const colorClass = palette[seed % palette.length];
  return (
    <span className={`avatar avatar-${size} ${colorClass} ${className}`.trim()} aria-label={name || 'User'} title={name || 'User'}>
      {getInitials(name)}
    </span>
  );
}
