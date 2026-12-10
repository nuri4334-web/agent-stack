import { TARGET_SOURCES, findTargetSource } from '../targets';

/**
 * Shared autocomplete dropdown driven entirely by the target source configuration table
 * (`#` channels, `@` Jira projects, `+` people, and extensible sources like `repo:` or `/`).
 */
export function TargetPicker({
  open = true,
  isOpen = true,
  source = null,
  sources = TARGET_SOURCES,
  kind = '',
  trigger = '',
  filteredItems,
  items,
  channels,
  projects,
  people,
  query = '',
  highlightedIndex = 0,
  onSelect,
}) {
  if (!open || isOpen === false) return null;

  const resolvedSource = findTargetSource({ source, trigger, kind }, sources);
  if (!resolvedSource) return null;

  let normalized;
  if (Array.isArray(filteredItems)) {
    normalized = filteredItems;
  } else {
    const legacyFallback =
      resolvedSource.trigger === '@'
        ? projects
        : resolvedSource.trigger === '+'
          ? people
          : resolvedSource.trigger === '#'
            ? channels
            : undefined;
    const rawItems =
      Array.isArray(items) && items.length > 0
        ? items
        : Array.isArray(legacyFallback)
          ? legacyFallback
          : Array.isArray(items)
            ? items
            : [];
    normalized =
      typeof resolvedSource.filter === 'function'
        ? resolvedSource.filter(rawItems, query)
        : rawItems;
  }

  const ariaLabel = resolvedSource.ariaLabel || 'Targets';
  const testId = resolvedSource.testId || 'target-picker';

  if (normalized.length === 0) {
    return (
      <ul
        className="channel-picker-dropdown target-picker-dropdown"
        role="listbox"
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <li className="target-picker-empty" role="status">
          {resolvedSource.emptyText}
        </li>
      </ul>
    );
  }

  const safeIndex = Math.min(Math.max(0, highlightedIndex), normalized.length - 1);
  const optionPrefix = testId.replace(/-picker$/, '');

  return (
    <ul
      className="channel-picker-dropdown target-picker-dropdown"
      role="listbox"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {normalized.map((item, idx) => {
        const val = String(resolvedSource.value(item) ?? '');
        const rawLabel = String(resolvedSource.label(item) ?? val);
        const strippedLabel = rawLabel.startsWith(resolvedSource.trigger)
          ? rawLabel.slice(resolvedSource.trigger.length)
          : rawLabel;
        const splitPrefix = `${val} — `;
        const primaryText = strippedLabel.startsWith(splitPrefix) ? val : strippedLabel;
        const secondaryText = strippedLabel.startsWith(splitPrefix)
          ? strippedLabel.slice(splitPrefix.length)
          : '';

        return (
          <li
            key={val || idx}
            role="option"
            aria-selected={idx === safeIndex}
            className={`target-picker-item ${idx === safeIndex ? 'active' : ''}`}
            data-testid={`${optionPrefix}-option-${val}`}
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect?.(val);
            }}
            onClick={() => onSelect?.(val)}
          >
            <span className="target-picker-primary">
              <span className="target-picker-sigil" aria-hidden="true">
                {resolvedSource.trigger}
              </span>
              {primaryText}
            </span>
            {secondaryText && <span className="target-picker-secondary">{secondaryText}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export default TargetPicker;
