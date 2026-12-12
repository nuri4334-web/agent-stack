import Icon from '../Icon';
import Button from './Button';

const DEFAULT_SECTIONS = [
  {
    title: 'Monitoring',
    items: [
      { id: 'overview', label: 'Overview', icon: 'shield' },
      { id: 'stopped', label: 'Stopped requests', icon: 'x' },
      { id: 'activity', label: 'Activity log', icon: 'clock' },
      { id: 'actions', label: 'Actions', icon: 'shieldCheck' },
      { id: 'ai', label: 'AI calls & tokens', icon: 'sparkle' },
      { id: 'flagged', label: 'Flagged messages', icon: 'alert' },
      { id: 'detector', label: 'Detector', icon: 'radar' },
    ],
  },
  {
    title: 'Access',
    items: [
      { id: 'channels', label: 'Channels & projects', icon: 'hash' },
      { id: 'repositories', label: 'Repositories', icon: 'link' },
      { id: 'people', label: 'People & sessions', icon: 'users' },
      { id: 'sync', label: 'Sync', icon: 'refresh' },
    ],
  },
];

/** Security sidebar navigation (becomes horizontal scrollable tabs on mobile viewports). */
export function SideNav({
  sections,
  items,
  active = 'overview',
  onChange,
  counts = {},
  onRefresh,
  refreshing = false,
  ariaLabel = 'Security sections',
  className = '',
}) {
  const groups =
    Array.isArray(sections) && sections.length > 0
      ? sections
      : Array.isArray(items) && items.length > 0
        ? [{ title: '', items }]
        : DEFAULT_SECTIONS;

  return (
    <nav className={['admin-sidebar', 'side-nav', className].filter(Boolean).join(' ')} aria-label={ariaLabel}>
      {groups.map((section, groupIdx) => (
        <div key={section.title || `group-${groupIdx}`} className="sidebar-group">
          {section.title && <span className="sidebar-title">{section.title}</span>}
          <ul>
            {(section.items || []).map((item) => {
              const isActive =
                active === item.id ||
                (active === 'request' && item.id === 'activity') ||
                (active === 'masked' && item.id === 'flagged');
              const count = counts[item.id] ?? item.count;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`sidebar-item ${isActive ? 'is-active' : ''}`}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onChange?.(item.id)}
                  >
                    {item.icon && <Icon name={item.icon} size={18} />}
                    <span>{item.label}</span>
                    {count !== undefined && count !== null && (
                      <span
                        className={`sidebar-count ${typeof count === 'string' ? 'sidebar-count-text' : ''}`}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {onRefresh && (
        <Button
          variant="primary"
          icon="refresh"
          loading={refreshing}
          className="sidebar-refresh"
          onClick={onRefresh}
        >
          {refreshing ? 'Loading…' : 'Refresh all'}
        </Button>
      )}
    </nav>
  );
}

export default SideNav;
