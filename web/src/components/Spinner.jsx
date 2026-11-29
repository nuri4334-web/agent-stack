/** Accessible loading spinner (respects prefers-reduced-motion: reduce). */
export function Spinner({ label = 'Loading…', size = 'md', inline = false, className = '' }) {
  const sizeClass = size === 'sm' ? 'spinner-sm' : size === 'lg' ? 'spinner-lg' : '';

  return (
    <span
      className={['spinner-wrap', inline ? 'spinner-inline' : '', className]
        .filter(Boolean)
        .join(' ')}
      role="status"
      aria-live="polite"
    >
      <span className={['spinner-ring', sizeClass].filter(Boolean).join(' ')} aria-hidden="true" />
      {label && <span className="spinner-label">{label}</span>}
    </span>
  );
}

export default Spinner;
