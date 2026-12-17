import { useEffect, useId, useState } from 'react';
import Icon from '../Icon';

/**
 * Page layout of the redesign: a side menu (~260 px, left), the main column and an optional right panel (~320 px).
 * On narrow screens the side menu and the right panel become drawers that a button opens.
 *
 * Props: `sidebar` (node), `aside` (node), `sidebarLabel`, `asideLabel` (button and landmark names),
 * `asideSignal` (a counter; when it grows the right panel opens on narrow screens), `className`, `children` (the main column). Nothing here fetches or stores data.
 */
export default function PageShell({
  sidebar = null,
  aside = null,
  sidebarLabel = 'Menu',
  asideLabel = 'Details',
  className = '',
  asideSignal = 0,
  children,
  ...rest
}) {
  const [drawer, setDrawer] = useState(null); // null | 'side' | 'aside'
  const baseId = useId();

  // A screen can raise `asideSignal` (a counter) to open the right panel on a narrow screen (e.g. a new approval card).
  const [signalSeen, setSignalSeen] = useState(asideSignal);
  if (asideSignal !== signalSeen) {
    setSignalSeen(asideSignal);
    if (asideSignal) setDrawer('aside');
  }

  useEffect(() => {
    if (!drawer || typeof document === 'undefined') return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setDrawer(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);

  const classes = ['page-shell', sidebar ? 'has-side' : '', aside ? 'has-aside' : '', drawer ? `drawer-${drawer}` : '', className]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} {...rest}>
      {sidebar && (
        <aside className="shell-side" id={`${baseId}-side`} aria-label={sidebarLabel}>
          {sidebar}
        </aside>
      )}
      <div className="shell-main">
        {(sidebar || aside) && (
          <div className="shell-drawer-bar">
            {sidebar && (
              <button
                type="button"
                className="shell-drawer-btn shell-btn-side"
                aria-expanded={drawer === 'side'}
                aria-controls={`${baseId}-side`}
                onClick={() => setDrawer(drawer === 'side' ? null : 'side')}
              >
                <Icon name="menu" size={18} />
                {sidebarLabel}
              </button>
            )}
            {aside && (
              <button
                type="button"
                className="shell-drawer-btn shell-btn-aside"
                aria-expanded={drawer === 'aside'}
                aria-controls={`${baseId}-aside`}
                onClick={() => setDrawer(drawer === 'aside' ? null : 'aside')}
              >
                <Icon name="info" size={18} />
                {asideLabel}
              </button>
            )}
          </div>
        )}
        {children}
      </div>
      {aside && (
        <aside className="shell-aside" id={`${baseId}-aside`} aria-label={asideLabel}>
          {aside}
        </aside>
      )}
      {drawer && <button type="button" className="shell-backdrop" aria-label="Close panel" onClick={() => setDrawer(null)} />}
    </div>
  );
}
