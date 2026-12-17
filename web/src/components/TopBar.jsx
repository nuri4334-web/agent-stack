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
  onSelectSlack,
  onSelectJira,
  onSelectGithub,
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
  const slackLinked = user?.slack_linked === true;
  const jiraLinked = user?.jira_linked === true;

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
            <button
              type="button"
              className={`segment nav-link ${activePage === 'slack' ? 'segment-active active' : ''}`}
              aria-current={activePage === 'slack' ? 'page' : undefined}
              data-testid="nav-slack"
              onClick={() => onSelectSlack?.()}
            >
              <Icon name="slack" size={16} />
              Slack
            </button>
            <button
              type="button"
              className={`segment nav-link ${activePage === 'jira' ? 'segment-active active' : ''}`}
              aria-current={activePage === 'jira' ? 'page' : undefined}
              data-testid="nav-jira"
              onClick={() => onSelectJira?.()}
            >
              <Icon name="hash" size={16} />
              Jira
            </button>
            <button
              type="button"
              className={`segment nav-link ${activePage === 'github' ? 'segment-active active' : ''}`}
              aria-current={activePage === 'github' ? 'page' : undefined}
              data-testid="nav-github"
              onClick={() => onSelectGithub?.()}
            >
              <Icon name="link" size={16} />
              GitHub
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
                  <span>{isAdmin ? 'Admin' : 'User'}</span>
                  {slackLinked && (
                    <span
                      className="profile-link-badge"
                      data-provider="slack"
                      data-linked="true"
                    >
                      Slack ✓
                    </span>
                  )}
                  {jiraLinked && (
                    <span
                      className="profile-link-badge"
                      data-provider="jira"
                      data-linked="true"
                    >
                      Jira ✓
                    </span>
                  )}
                </span>
              </span>
            </button>

            {profileOpen && (
              <div className="popover" role="dialog" aria-label="Account details">
                <div className="popover-note">
                  Signed in as <strong>{user.username}</strong>
                </div>
                <ul className="popover-connections" aria-label="Connected accounts">
                  <li className={slackLinked ? 'conn-linked' : 'conn-missing'}>
                    {slackLinked ? 'Slack ✓' : 'Slack · Not connected'}
                  </li>
                  <li className={jiraLinked ? 'conn-linked' : 'conn-missing'}>
                    {jiraLinked ? 'Jira ✓' : 'Jira · Not connected'}
                  </li>
                </ul>
                <p className="popover-help">
                  {!slackLinked && !jiraLinked
                    ? 'Connect your Slack or Jira account from the Chat screen to ask questions.'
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
