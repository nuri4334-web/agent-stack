import { useEffect, useState } from 'react';
import {
  activateAdminPerson,
  createAdminInvite,
  deactivateAdminPerson,
} from '../../api';
import Avatar from '../../components/Avatar';
import Button from '../../components/Button';
import ErrorBox from '../../components/ErrorBox';
import Input from '../../components/Input';
import { formatShortTime as formatTime } from '../../format';
import { sessionTimeLeft } from '../../explain';
import { PageHead, ResourceState } from './shared';

export function PeopleTab({
  people,
  accounts,
  sessions,
  currentUser = null,
  reloadKey = 0,
  onCreateInvite = createAdminInvite,
  onDeactivate = deactivateAdminPerson,
  onActivate = activateAdminPerson,
  onRefresh,
  onSessionLost,
  initialInviteOpen = false,
  initialCreatedInvite = null,
  initialConfirmPerson = null,
  initialActionError = null,
}) {
  const [now] = useState(() => Date.now());

  // Invite modal state — invite URL lives strictly in local React state while modal is open.
  const [inviteOpen, setInviteOpen] = useState(initialInviteOpen);
  const [inviteUsername, setInviteUsername] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState(null);
  const [createdInvite, setCreatedInvite] = useState(initialCreatedInvite);
  const [copied, setCopied] = useState(false);

  // Deactivate/Activate state
  const [confirmPerson, setConfirmPerson] = useState(initialConfirmPerson);
  const [actionBusyUser, setActionBusyUser] = useState('');
  const [actionError, setActionError] = useState(initialActionError);

  const peopleResource = people || accounts;

  const closeInviteModal = () => {
    setInviteOpen(false);
    setInviteUsername('');
    setInviteName('');
    setInviteError(null);
    setCreatedInvite(null);
    setCopied(false);
  };

  // Clear one-time invite link if the admin triggers an external Refresh all.
  const [lastExternalReload, setLastExternalReload] = useState(reloadKey);
  const [ignoreNextReload, setIgnoreNextReload] = useState(false);
  if (reloadKey !== lastExternalReload) {
    setLastExternalReload(reloadKey);
    if (ignoreNextReload) {
      setIgnoreNextReload(false);
    } else if (createdInvite) {
      setCreatedInvite(null);
      setCopied(false);
      setInviteOpen(false);
    }
  }

  useEffect(() => {
    if (!inviteOpen && !confirmPerson) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (inviteOpen) {
          setInviteOpen(false);
          setInviteUsername('');
          setInviteName('');
          setInviteError(null);
          setCreatedInvite(null);
          setCopied(false);
        }
        if (confirmPerson) {
          setConfirmPerson(null);
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [inviteOpen, confirmPerson]);

  const handleOpenInvite = () => {
    setInviteUsername('');
    setInviteName('');
    setInviteError(null);
    setCreatedInvite(null);
    setCopied(false);
    setInviteOpen(true);
  };

  const handleSubmitInvite = async (e) => {
    e.preventDefault();
    if (inviteBusy) return;
    const cleanUsername = inviteUsername.trim();
    const cleanName = inviteName.trim();
    if (!cleanUsername || !cleanName) {
      setInviteError({ code: 'INVALID_REQUEST', message: 'Please enter both username and name.' });
      return;
    }
    setInviteBusy(true);
    setInviteError(null);
    try {
      const result = await onCreateInvite(cleanUsername, cleanName);
      setCreatedInvite(result);
      setCopied(false);
      setIgnoreNextReload(true);
      onRefresh?.();
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setInviteError({
        code: err?.code || 'SERVER_ERROR',
        message: err?.message || 'Could not create invite link.',
      });
    } finally {
      setInviteBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!createdInvite?.invite_url) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(createdInvite.invite_url);
        setCopied(true);
      }
    } catch {
      setCopied(false);
    }
  };

  const handleConfirmDeactivate = async () => {
    if (!confirmPerson || actionBusyUser) return;
    const target = confirmPerson;
    setActionBusyUser(target.username);
    setActionError(null);
    try {
      await onDeactivate(target.username);
      setConfirmPerson(null);
      onRefresh?.();
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setConfirmPerson(null);
      setActionError({
        code: err?.code || 'SERVER_ERROR',
        message: err?.message || 'Could not deactivate this account.',
      });
    } finally {
      setActionBusyUser('');
    }
  };

  const handleActivate = async (person) => {
    if (!person || actionBusyUser) return;
    setActionBusyUser(person.username);
    setActionError(null);
    try {
      await onActivate(person.username);
      onRefresh?.();
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setActionError({
        code: err?.code || 'SERVER_ERROR',
        message: err?.message || 'Could not activate this account.',
      });
    } finally {
      setActionBusyUser('');
    }
  };

  return (
    <div className="tab-panel">
      <PageHead
        title="People & sessions"
        lead="Who can sign in and who is signed in now. Passwords and session keys are never shown."
      >
        <Button variant="primary" onClick={handleOpenInvite}>
          Invite person
        </Button>
      </PageHead>

      {actionError && (
        <ErrorBox
          code={actionError.code}
          message={actionError.message}
        />
      )}

      <div className="panel-grid">
        <section className="panel">
          <h3>Accounts</h3>
          <ResourceState resource={peopleResource} what="accounts">
            {(list) =>
              !Array.isArray(list) || list.length === 0 ? (
                <p className="mini-muted">No accounts found.</p>
              ) : (
                <ul className="people-list">
                  {list.map((acc, idx) => {
                    const isSelf = Boolean(
                      currentUser?.username && acc.username === currentUser.username,
                    );
                    const busy = actionBusyUser === acc.username;
                    return (
                      <li
                        key={acc.username}
                        className={`person-row ${acc.active ? '' : 'is-inactive'}`}
                        style={{ '--i': idx }}
                      >
                        <Avatar name={acc.name || acc.username} />
                        <span className="person-main">
                          <span className="person-name">{acc.name}</span>
                          <span className="person-user">@{acc.username}</span>
                        </span>
                        <span className="person-chips">
                          <span className={`chip-status ${acc.role === 'admin' ? 'chip-dark' : 'chip-neutral'}`}>
                            {acc.role === 'admin' ? 'Admin' : 'User'}
                          </span>
                          <span className={`chip-status ${acc.active ? 'chip-ok' : 'chip-stop'}`}>
                            {acc.active ? 'Active' : 'Inactive'}
                          </span>
                          <span className={`chip-status ${acc.slack_linked ? 'chip-ok' : 'chip-warn'}`}>
                            {acc.slack_linked ? 'Slack linked' : 'No Slack'}
                          </span>
                          <span className={`chip-status ${acc.jira_linked ? 'chip-ok' : 'chip-neutral'}`}>
                            {acc.jira_linked ? 'Jira linked' : 'No Jira'}
                          </span>
                          {acc.invite_pending === true && (
                            <span className="chip-status chip-warn">Invite pending</span>
                          )}
                        </span>
                        <span className="person-actions">
                          {isSelf ? (
                            <span className="person-self-tag">You</span>
                          ) : acc.active ? (
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={Boolean(actionBusyUser)}
                              loading={busy}
                              onClick={() => {
                                setActionError(null);
                                setConfirmPerson(acc);
                              }}
                            >
                              Deactivate
                            </Button>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={Boolean(actionBusyUser)}
                              loading={busy}
                              onClick={() => handleActivate(acc)}
                            >
                              Activate
                            </Button>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )
            }
          </ResourceState>
        </section>

        <section className="panel">
          <h3>Signed in now</h3>
          <ResourceState resource={sessions} what="sessions">
            {(list) =>
              !Array.isArray(list) || list.length === 0 ? (
                <p className="mini-muted">Nobody is signed in.</p>
              ) : (
                <ul className="session-list">
                  {list.map((sess, idx) => {
                    const left = sessionTimeLeft(sess.expires_at, now);
                    const displayName = sess.name || sess.username || sess.person || 'Unknown';
                    const handle = sess.username || sess.person || '';
                    return (
                      <li
                        key={`${handle || idx}-${sess.created_at}`}
                        className="session-row"
                        style={{ '--i': idx }}
                      >
                        <Avatar name={displayName} tone="ok" />
                        <span className="person-main">
                          <span className="person-name">
                            {displayName}
                            {handle && handle !== displayName && (
                              <span className="session-handle"> @{handle}</span>
                            )}
                          </span>
                          <span className="person-user">
                            Signed in {formatTime(sess.created_at)} · last seen{' '}
                            {formatTime(sess.last_seen_at)}
                          </span>
                          <span className="session-bar" aria-label={left.label}>
                            <span style={{ '--w': `${left.fraction * 100}%` }} />
                          </span>
                        </span>
                        <span className="session-left">{left.label}</span>
                      </li>
                    );
                  })}
                </ul>
              )
            }
          </ResourceState>
        </section>
      </div>

      {inviteOpen && (
        <div className="modal-backdrop" role="presentation" onClick={closeInviteModal}>
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="invite-modal-title">Invite person</h3>
            </div>

            {createdInvite ? (
              <div className="modal-body">
                <p className="panel-note">
                  Send this invite link to the person. It is shown only once and will disappear when
                  you close this window.
                </p>
                <div className="invite-link-box">
                  <input
                    type="text"
                    readOnly
                    className="text-input mono"
                    aria-label="Invite link"
                    value={createdInvite.invite_url || ''}
                  />
                  <Button variant="primary" size="sm" onClick={handleCopyInvite}>
                    {copied ? 'Copied' : 'Copy link'}
                  </Button>
                </div>
                {copied && (
                  <p className="invite-copied-note" role="status">
                    Invite link copied to clipboard.
                  </p>
                )}
                {createdInvite.expires_at && (
                  <p className="muted small">Expires {formatTime(createdInvite.expires_at)}</p>
                )}
                <div className="modal-actions">
                  <Button variant="secondary" onClick={closeInviteModal}>
                    Close
                  </Button>
                </div>
              </div>
            ) : (
              <form className="modal-body" onSubmit={handleSubmitInvite}>
                <p className="panel-note">
                  Creates a user account (or replaces a pending invite) and generates a one-time
                  link so the person can set their own password.
                </p>
                <Input
                  id="invite-username"
                  label="Username"
                  value={inviteUsername}
                  onChange={(e) => setInviteUsername(e.target.value)}
                  placeholder="e.g. ece"
                  autoComplete="off"
                  required
                />
                <Input
                  id="invite-name"
                  label="Full name"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="e.g. Ece Kaya"
                  autoComplete="off"
                  required
                />
                {inviteError && (
                  <ErrorBox code={inviteError.code} message={inviteError.message} />
                )}
                <div className="modal-actions">
                  <Button variant="secondary" onClick={closeInviteModal} disabled={inviteBusy}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" loading={inviteBusy}>
                    Create invite link
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {confirmPerson && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => !actionBusyUser && setConfirmPerson(null)}
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="deactivate-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="deactivate-modal-title">Deactivate account</h3>
            </div>
            <div className="modal-body">
              <p className="panel-note">
                Deactivate <strong>{confirmPerson.name}</strong> (@{confirmPerson.username})? Their
                active sessions will end immediately and they will not be able to sign in until
                reactivated.
              </p>
              <div className="modal-actions">
                <Button
                  variant="secondary"
                  onClick={() => setConfirmPerson(null)}
                  disabled={Boolean(actionBusyUser)}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  loading={actionBusyUser === confirmPerson.username}
                  onClick={handleConfirmDeactivate}
                >
                  Confirm
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default PeopleTab;
