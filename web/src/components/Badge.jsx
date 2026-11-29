import Icon from '../Icon';
import { normalizeTone } from '../format';

const TONE_CLASS = {
  ok: 'badge-success chip-ok',
  warn: 'badge-warning chip-warn',
  stop: 'badge-danger chip-stop',
  info: 'badge-info',
  dark: 'badge-dark chip-dark',
  neutral: 'badge-neutral chip-neutral',
};

/** Pill-shaped status or count badge. */
export function Badge({
  children,
  label,
  tone = 'neutral',
  icon,
  title,
  className = '',
  ...rest
}) {
  const isAlarm = tone === 'alarm';
  const resolvedTone = normalizeTone(tone);
  const baseClass = isAlarm ? 'alarm-badge' : `badge ${TONE_CLASS[resolvedTone] || TONE_CLASS.neutral}`;
  const content = children ?? label ?? '';

  return (
    <span
      className={[baseClass, className].filter(Boolean).join(' ')}
      title={title}
      {...rest}
    >
      {icon && <Icon name={icon} size={13} />}
      {content}
    </span>
  );
}

export default Badge;
