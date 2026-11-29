import { filterChannels } from '../security';
import {
  EMPTY_CHANNELS_MESSAGE,
  EMPTY_PROJECTS_MESSAGE,
  filterProjects,
} from '../targets';

/**
 * Shared autocomplete dropdown for Slack channels (`#`) and Jira projects (`@`).
 * Shows only server-returned items, or a clear empty-state message when the user has none.
 */
export function TargetPicker({
  open = true,
  kind = '',
  trigger = '',
  items = [],
  channels = [],
  projects = [],
  query = '',
  hasAnyItems,
  highlightedIndex = 0,
  onSelect,
}) {
  if (!open) return null;

  const isJira = kind === 'jira' || kind === 'project' || trigger === '@';
  const hasExplicitItems = Array.isArray(items) && items.length > 0;
  const sourceItems = hasExplicitItems ? items : isJira ? projects : channels;
  const normalized = isJira
    ? filterProjects(sourceItems, query)
    : filterChannels(sourceItems, query);
  const safeIndex =
    normalized.length > 0 ? Math.min(Math.max(0, highlightedIndex), normalized.length - 1) : 0;
  const isEmptyServerList = hasAnyItems === false || hasAnyItems === undefined;

  const ariaLabel = isJira ? 'Jira projects' : 'Channels';
  const testId = isJira ? 'project-picker' : 'channel-picker';

  if (normalized.length === 0) {
    const emptyText = isJira
      ? isEmptyServerList
        ? EMPTY_PROJECTS_MESSAGE
        : 'No matching projects'
      : isEmptyServerList
        ? EMPTY_CHANNELS_MESSAGE
        : 'No matching channels';

    return (
      <ul
        className="channel-picker-dropdown target-picker-dropdown"
        role="listbox"
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <li className="target-picker-empty" role="status">
          {emptyText}
        </li>
      </ul>
    );
  }

  return (
    <ul
      className="channel-picker-dropdown target-picker-dropdown"
      role="listbox"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {isJira
        ? normalized.map((project, idx) => (
            <li
              key={project.key}
              role="option"
              aria-selected={idx === safeIndex}
              className={`target-picker-item ${idx === safeIndex ? 'active' : ''}`}
              data-testid={`project-option-${project.key}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect?.(project.key);
              }}
              onClick={() => onSelect?.(project.key)}
            >
              <span className="target-picker-primary">
                <span className="target-picker-sigil" aria-hidden="true">
                  @
                </span>
                {project.key}
              </span>
              {project.name && <span className="target-picker-secondary">{project.name}</span>}
            </li>
          ))
        : normalized.map((channel, idx) => (
            <li
              key={channel}
              role="option"
              aria-selected={idx === safeIndex}
              className={`target-picker-item ${idx === safeIndex ? 'active' : ''}`}
              data-testid={`channel-option-${channel}`}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect?.(channel);
              }}
              onClick={() => onSelect?.(channel)}
            >
              <span className="target-picker-primary">
                <span className="target-picker-sigil" aria-hidden="true">
                  #
                </span>
                {channel}
              </span>
            </li>
          ))}
    </ul>
  );
}

export default TargetPicker;
