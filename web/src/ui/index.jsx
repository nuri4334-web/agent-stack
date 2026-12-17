// Small shared building blocks of the redesign (S6-30). Presentation only: no data fetching, no storage.
// Existing pieces that stay in use: Card, Button, Badge, Avatar, Banner, ErrorBox, EmptyState, Spinner, Input.
import Icon from '../Icon';

const cx = (...parts) => parts.filter(Boolean).join(' ');

/** Brand mark of a source (slack | jira | github), tinted with a theme variable (`--brand-*`). */
export function ProviderIcon({ provider = 'slack', size = 20, className = '' }) {
  const name = provider === 'jira' ? 'jira' : provider === 'github' ? 'github' : 'slackMark';
  return (
    <span className={cx('provider-icon', `provider-${provider}`, className)} aria-hidden="true">
      <Icon name={name} size={size} />
    </span>
  );
}

/** A metric card: icon chip, label, big value and an optional hint line (use the hint to say what the number counts). */
export function StatCard({ icon, label, value, hint, tone = 'lime', className = '', ...rest }) {
  return (
    <div className={cx('stat-card', `stat-${tone}`, className)} {...rest}>
      {icon && (
        <span className="stat-card-icon" aria-hidden="true">
          <Icon name={icon} size={22} />
        </span>
      )}
      <div className="stat-card-body">
        <span className="stat-card-label">{label}</span>
        <span className="stat-card-value">{value}</span>
        {hint && <span className="stat-card-hint">{hint}</span>}
      </div>
    </div>
  );
}

/** Rounded status label. tone: ok | warn | stop | info | neutral | lime. */
export function StatusPill({ tone = 'neutral', icon, children, className = '', ...rest }) {
  return (
    <span className={cx('status-pill', `pill-${tone}`, className)} {...rest}>
      {icon && <Icon name={icon} size={13} />}
      {children}
    </span>
  );
}

/**
 * Table in the redesign style. `columns`: [{ key, header, render?(row), className?, align? }], `rows`: array,
 * `rowKey(row)` gives a stable id. `onRowClick(row)` makes rows buttons-like (keyboard: Enter / Space).
 */
export function DataTable({ columns, rows, rowKey, onRowClick, caption, empty = null, className = '', ...rest }) {
  if (!rows || rows.length === 0) return empty;
  return (
    <div className={cx('data-table-wrap', className)}>
      <table className="data-table" {...rest}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key} scope="col" className={cx(col.className, col.align ? `align-${col.align}` : '')}>
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={onRowClick ? 'is-clickable' : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={
                onRowClick
                  ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onRowClick(row);
                      }
                    }
                  : undefined
              }
            >
              {columns.map((col) => (
                <td key={col.key} className={cx(col.className, col.align ? `align-${col.align}` : '')}>
                  {col.render ? col.render(row) : row[col.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Search box with a magnifier. Pass `label` for the accessible name; everything else goes to the <input>. */
export function SearchBox({ label, className = '', inputRef, ...rest }) {
  return (
    <label className={cx('search-box', className)}>
      <Icon name="search" size={18} />
      <input ref={inputRef} type="search" aria-label={label} autoComplete="off" spellCheck={false} {...rest} />
    </label>
  );
}

/** Side-menu group: a heading plus buttons. items: [{ id, label, icon?, leading?, count?, active?, onSelect }]. */
export function SideMenuGroup({ title, icon, items, className = '', ariaLabel }) {
  return (
    <div className={cx('side-group', className)}>
      {title && (
        <div className="side-group-title">
          {icon}
          <span>{title}</span>
        </div>
      )}
      {items.length > 0 && (
      <ul aria-label={ariaLabel || title}>
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className={cx('side-item', item.active ? 'is-active' : '')}
              aria-current={item.active ? 'true' : undefined}
              onClick={item.onSelect}
              {...(item.attrs || {})}
            >
              {item.leading ?? (item.icon ? <Icon name={item.icon} size={18} /> : null)}
              <span className="side-item-label">{item.label}</span>
              {item.count !== undefined && item.count !== null && <span className="side-item-count">{item.count}</span>}
            </button>
          </li>
        ))}
      </ul>
      )}
    </div>
  );
}

/** Round avatar with initials; the color is picked from the name (stable), using `--avatar-*` variables. */
export function InitialAvatar({ name = '', size = 'md', className = '' }) {
  const text = String(name || '').trim();
  const parts = text.split(/\s+/).filter(Boolean);
  const initials = parts.length === 0 ? '' : (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) % 4;
  return (
    <span className={cx('initial-avatar', `avatar-tone-${hash}`, size === 'sm' ? 'is-sm' : '', size === 'lg' ? 'is-lg' : '', className)} title={text || undefined}>
      {initials || <Icon name="user" size={16} />}
    </span>
  );
}
