import Icon from '../Icon';
import { normalizeTone } from '../format';
import { useCountUp } from '../useMotion';

/** Summary metric tile with label, count-up value (respecting reduced motion), optional note, and optional click filter behavior. */
export function StatTile({
  label = '',
  value = 0,
  note,
  tone = 'neutral',
  icon,
  index = 0,
  format,
  onClick,
  selected = false,
  className = '',
}) {
  const isNumeric = typeof value === 'number' || (typeof value === 'string' && value !== '' && Number.isFinite(Number(value)));
  const numericTarget = isNumeric ? Number(value) : 0;
  const counted = useCountUp(numericTarget);
  const resolvedTone = normalizeTone(tone);
  const active = isNumeric ? numericTarget > 0 && resolvedTone !== 'neutral' : resolvedTone !== 'neutral';
  const displayValue = !isNumeric ? value : format ? format(counted) : counted;

  const classes = [
    'tile',
    active ? `tile-${resolvedTone}` : '',
    onClick ? 'tile-interactive' : '',
    selected ? 'tile-selected' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <span className="tile-top">
        {icon && <Icon name={icon} size={18} />}
        <span className="tile-label">{label}</span>
      </span>
      <span className="tile-value">{displayValue}</span>
      {note && <span className="tile-note">{note}</span>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={classes}
        style={{ '--i': index }}
        onClick={onClick}
        aria-pressed={Boolean(selected)}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={classes} style={{ '--i': index }}>
      {content}
    </div>
  );
}

export default StatTile;
