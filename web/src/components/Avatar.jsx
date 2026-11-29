import Icon from '../Icon';
import { getInitials } from '../format';

/** Circular initials avatar (falls back to a user icon when no name is given). */
export function Avatar({
  name = '',
  initials,
  tone = 'default',
  size = 'md',
  icon,
  title,
  className = '',
  ...rest
}) {
  const sizeClass = size === 'sm' ? 'avatar-sm' : size === 'lg' ? 'avatar-lg' : '';
  const toneClass = tone && tone !== 'default' ? `avatar-${tone}` : '';
  const iconSize = size === 'lg' ? 20 : size === 'sm' ? 14 : 16;
  const label = initials || (name ? getInitials(name) : '');

  return (
    <span
      className={['avatar', sizeClass, toneClass, className].filter(Boolean).join(' ')}
      title={title || name || undefined}
      {...rest}
    >
      {label || <Icon name={icon || 'user'} size={iconSize} />}
    </span>
  );
}

export default Avatar;
