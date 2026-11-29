import Icon from '../Icon';

/** Calm empty-state container with icon, headline/message, and optional action. */
export function EmptyState({
  icon = 'clock',
  title = '',
  description,
  text,
  action,
  children,
  className = '',
  ...rest
}) {
  const bodyText = description ?? text;
  const hasContent = Boolean(title || bodyText || children || action);

  return (
    <div
      className={['meta-box', 'empty-state', 'empty-state-box', className]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {icon && (
        <span className="empty-state-icon" aria-hidden="true">
          <Icon name={icon} size={22} />
        </span>
      )}
      <div className="empty-state-body">
        {title && <div className="empty-state-title">{title}</div>}
        {bodyText && <p className="empty-state-text">{bodyText}</p>}
        {!hasContent && <p className="empty-state-text">Nothing here yet.</p>}
        {children}
        {action && <div className="empty-state-action">{action}</div>}
      </div>
    </div>
  );
}

export default EmptyState;
