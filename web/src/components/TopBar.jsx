import { useEffect, useRef, useState } from 'react';
import Icon from '../Icon';
import ThemeToggle from '../ThemeToggle';
import Avatar from './Avatar';

/** Persistent top bar: Agent Stack brand, Chat/Security tabs, theme toggle, and profile badge. */
export function TopBar({
  user = null,
  activePage = 'chat',
  onSelectChat,
  onSelectSecurity,
  onLogout,
  showAuthNav = true,
}) {
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef(null);

  useEffect(() => {
    if (!profileOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setProfileOpen(false);
    };
    const onPointerDown = (e) => {
      if (profileRef.current && !profileRef.current.contains(e.target)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [profileOpen]);

  const isAdmin = user?.role === 'admin';
  const displayName = user?.name || user?.username || '';
  const isSecurityActive = activePage === 'security' || activePage === 'panel';

  return (
    <header className="navbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <Icon name="shieldCheck" size={20} />
        </span>
        <span className="brand-name">Agent Stack</span>
      </div>

      {user && showAuthNav ? (
        <>
          <nav className="segmented nav-segmented" aria-label="Pages">
            <button
              type="button"
              className={`segment nav-link ${activePage === 'chat' ? 'segment-active active' : ''}`}
              aria-current={activePage === 'chat' ? 'page' : undefined}
              onClick={() => onSelectChat?.()}
            >
              <Icon name="chat" size={16} />
              Chat
            </button>
            {isAdmin && (
              <button
                type="button"
                className={`segment nav-link ${isSecurityActive ? 'segment-active active' : ''}`}
                aria-current={isSecurityActive ? 'page' : undefined}
                onClick={() => onSelectSecurity?.()}
              >
                <Icon name="shield" size={16} />
                Security
              </button>
            )}
          </nav>

          <ThemeToggle />

          <div className="profile-wrapper" ref={profileRef}>
            <button
              type="button"
              className="profile-pill"
              onClick={() => setProfileOpen((open) => !open)}
              aria-expanded={profileOpen}
              aria-haspopup="dialog"
            >
              <Avatar name={displayName} />
              <span className="profile-text">
                <span className="profile-name">{displayName}</span>
                <span className="profile-role">
                  {isAdmin ? 'Admin' : 'User'}
                  {user.slack_linked === false ? ' · no Slack' : ''}
                </span>
              </span>
            </button>

            {profileOpen && (
              <div className="popover" role="dialog" aria-label="Account details">
                <div className="popover-note">
                  Signed in as <strong>{user.username}</strong>
                </div>
                <p className="popover-help">
                  {user.slack_linked === false
                    ? 'Your account has no linked Slack account, so channel questions get no answer.'
                    : 'A session lasts at most 8 hours and is deleted on the server when you sign out.'}
                </p>
                <button
                  type="button"
                  className="popover-btn"
                  onClick={() => {
                    setProfileOpen(false);
                    onLogout?.();
                  }}
                >
                  <Icon name="logout" size={16} />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <span className="nav-hint">Secure team assistant</span>
          <ThemeToggle />
        </>
      )}
    </header>
  );
}

export default TopBar;
