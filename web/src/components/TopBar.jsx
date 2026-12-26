import { useEffect, useRef, useState } from 'react';
import Icon from '../Icon';
import ThemeToggle from '../ThemeToggle';
import { badgeText } from '../assistant';
import { TOPBAR_TEXTS } from '../redesignTexts';
import Avatar from './Avatar';

const NAV_ITEMS = [
  { page: 'chat', label: 'Chat', icon: 'chat', handler: 'onSelectChat' },
  { page: 'slack', label: 'Slack', icon: 'slackMark', handler: 'onSelectSlack', testId: 'nav-slack' },
  { page: 'jira', label: 'Jira', icon: 'jira', handler: 'onSelectJira', testId: 'nav-jira' },
  { page: 'github', label: 'GitHub', icon: 'github', handler: 'onSelectGithub', testId: 'nav-github' },
];

/**
 * Persistent top bar (S6-30): logo, Chat / Slack / Jira / GitHub (the active one is a lime pill), theme toggle,
 * notification bell and the user menu. Security stays here for admins. The bell shows the real assistant
 * count (`bell` from useAssistantBell) and opens the existing assistant panel.
 */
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
  bell = null,
}) {
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef(null);
  const handlers = { onSelectChat, onSelectSlack, onSelectJira, onSelectGithub };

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
  const githubLinked = user?.github_linked === true;
  const bellCount = bell?.count || 0;
  const bellBadge = badgeText(bellCount);

  return (
    <header className="navbar topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <Icon name="shieldCheck" size={22} />
        </span>
        <span className="brand-name">Agent Stack</span>
      </div>

      {user && showAuthNav ? (
        <>
          <nav className="segmented nav-segmented topbar-nav" aria-label="Pages">
            {NAV_ITEMS.map((item) => {
              const active = activePage === item.page;
              return (
                <button
                  key={item.page}
                  type="button"
                  className={`segment nav-link ${active ? 'segment-active active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  data-testid={item.testId}
                  onClick={() => handlers[item.handler]?.()}
                >
                  <Icon name={item.icon} size={18} />
                  {item.label}
                </button>
              );
            })}
            {isAdmin && (
              <button
                type="button"
                className={`segment nav-link ${isSecurityActive ? 'segment-active active' : ''}`}
                aria-current={isSecurityActive ? 'page' : undefined}
                onClick={() => onSelectSecurity?.()}
              >
                <Icon name="shield" size={18} />
                Security
              </button>
            )}
          </nav>

          <div className="topbar-actions">
            <ThemeToggle />

            {bell && (
              <button
                type="button"
                className="bell-button"
                data-testid="topbar-bell"
                aria-label={TOPBAR_TEXTS.bellLabel}
                aria-expanded={bell.open}
                onClick={() => bell.setOpen(!bell.open)}
              >
                <Icon name="bell" size={20} />
                {bellBadge && (
                  <span className="bell-badge" data-testid="topbar-bell-badge" aria-label={`${bellCount} new`}>
                    {bellBadge}
                  </span>
                )}
              </button>
            )}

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
                      <span className="profile-link-badge" data-provider="slack" data-linked="true">
                        Slack ✓
                      </span>
                    )}
                    {jiraLinked && (
                      <span className="profile-link-badge" data-provider="jira" data-linked="true">
                        Jira ✓
                      </span>
                    )}
                    {githubLinked && (
                      <span className="profile-link-badge" data-provider="github" data-linked="true">
                        GitHub ✓
                      </span>
                    )}
                  </span>
                </span>
                <Icon name="chevronDown" size={16} className="profile-caret" />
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
                    <li className={githubLinked ? 'conn-linked' : 'conn-missing'}>
                      {githubLinked ? 'GitHub ✓' : 'GitHub · Not connected'}
                    </li>
                  </ul>
                  <p className="popover-help">
                    {!slackLinked && !jiraLinked && !githubLinked
                      ? 'Connect your Slack, Jira or GitHub account from the Chat screen to ask questions.'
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
