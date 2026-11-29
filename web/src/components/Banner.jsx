import Icon from '../Icon';
import { normalizeTone } from '../format';

const DEFAULT_ICONS = {
  ok: 'check',
  warn: 'alert',
  stop: 'alert',
  info: 'info',
  dark: 'lock',
  neutral: 'shield',
};

/** Status banner (info / warn / error / success / dark): always pairs icon + text. */
export function Banner({
  tone = 'info',
  icon,
  title,
  text,
  children,
  role,
  pulse = false,
  className = '',
  ...rest
}) {
  const resolved = normalizeTone(tone);
  const iconName = icon || DEFAULT_ICONS[resolved] || 'info';
  const defaultRole = resolved === 'stop' || resolved === 'warn' ? 'alert' : 'status';

  return (
    <div
      className={['banner', 'verdict', `verdict-${resolved}`, `banner-${resolved}`, className]
        .filter(Boolean)
        .join(' ')}
      role={role || defaultRole}
      data-tone={resolved}
      {...rest}
    >
      <span
        className={`tone-icon tone-icon-${resolved} ${pulse ? 'tone-icon-pulse' : ''}`}
        aria-hidden="true"
      >
        <Icon name={iconName} size={20} />
      </span>
      <div className="verdict-body">
        {title && <div className="verdict-title">{title}</div>}
        {text && <p className="verdict-text">{text}</p>}
        {children}
      </div>
    </div>
  );
}

export default Banner;
