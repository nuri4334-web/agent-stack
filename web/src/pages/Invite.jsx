import { useEffect, useState } from 'react';
import { acceptInvite, getInvite } from '../api';
import Icon from '../Icon';
import Banner from '../components/Banner';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorBox from '../components/ErrorBox';
import Input from '../components/Input';
import Spinner from '../components/Spinner';

const INVITE_POINTS = [
  {
    icon: 'lock',
    title: 'Only what you may see',
    text: 'Answers come only from channels and projects you can see.',
  },
  {
    icon: 'eyeOff',
    title: 'Secrets never reach the AI',
    text: 'Keys, passwords and personal data are hidden first.',
  },
  {
    icon: 'shieldCheck',
    title: 'Seven checks, every time',
    text: 'Each Slack and Jira question is checked before and after the AI.',
  },
];

const INVITE_INVALID_MESSAGE = 'This invite link is not valid. Ask your admin for a new one.';
const INVITE_PASSWORD_RULE = 'Use at least 12 characters.';
const PASSWORD_MISMATCH_MESSAGE = 'Passwords do not match.';

function isInvalidInviteError(err) {
  if (!err) return false;
  if (typeof err === 'string') return err === 'INVITE_INVALID';
  return err.status === 404 || err.code === 'INVITE_INVALID';
}

function extractErrorMessage(err) {
  if (!err) return '';
  if (typeof err === 'string') return err === 'INVITE_INVALID' ? INVITE_INVALID_MESSAGE : err;
  return typeof err.message === 'string' ? err.message : '';
}

function resolveInitialStatus(token, resolvedInvite, initialStatus, initialError) {
  if (initialStatus) return initialStatus;
  if (resolvedInvite && typeof resolvedInvite === 'object') return 'ready';
  if (isInvalidInviteError(initialError)) return 'invalid';
  if (initialError) return 'error';
  if (typeof token !== 'string' || !token.trim()) return 'invalid';
  return 'loading';
}

function normalizeInitialError(resolvedInvite, initialError) {
  if (resolvedInvite || !initialError || isInvalidInviteError(initialError)) return null;
  if (typeof initialError === 'string') {
    return { code: 'SERVER_ERROR', message: initialError };
  }
  return {
    code: initialError.code || 'SERVER_ERROR',
    message: initialError.message || 'Could not verify this invite link.',
  };
}

/**
 * Invite activation page (/invite/<token>) in the same two-column layout as Login.
 * Security (K2): the invite token is NEVER rendered in the DOM, logged, put in a request body,
 * or saved to localStorage/sessionStorage — it is only passed to the URL path of /api/invites/{token}.
 */
export function Invite({
  token = '',
  inviteToken = '',
  currentUser = null,
  inviteData = null,
  initialInvite = null,
  initialStatus = null,
  initialError = '',
  initialPasswordError = '',
  initialConfirmError = '',
  loadInvite = getInvite,
  submitAccept = acceptInvite,
  onInviteAccepted,
  onGoToLogin,
  onGoToChat,
}) {
  const rawToken = token || inviteToken;
  const cleanToken = typeof rawToken === 'string' ? rawToken.trim() : '';
  const resolvedInvite = inviteData || initialInvite || null;

  const [status, setStatus] = useState(() =>
    resolveInitialStatus(cleanToken, resolvedInvite, initialStatus, initialError),
  );
  const [inviteInfo, setInviteInfo] = useState(resolvedInvite);
  const [loadError, setLoadError] = useState(() =>
    normalizeInitialError(resolvedInvite, initialError),
  );
  const [retryCount, setRetryCount] = useState(0);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState(
    () => initialPasswordError || (resolvedInvite && initialError ? extractErrorMessage(initialError) : ''),
  );
  const [confirmError, setConfirmError] = useState(initialConfirmError);
  const [formError, setFormError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!cleanToken || resolvedInvite || initialStatus || initialError) {
      return undefined;
    }
    let cancelled = false;
    async function verifyInvite() {
      try {
        const data = await loadInvite(cleanToken);
        if (!cancelled) {
          setInviteInfo(data || {});
          setStatus('ready');
          setLoadError(null);
        }
      } catch (err) {
        if (cancelled) return;
        if (err?.status === 404 || err?.code === 'INVITE_INVALID') {
          setStatus('invalid');
          setLoadError(null);
        } else {
          setStatus('error');
          setLoadError({
            code: err?.code || 'SERVER_ERROR',
            message: err?.message || 'Could not verify this invite link.',
          });
        }
      }
    }
    verifyInvite();
    return () => {
      cancelled = true;
    };
  }, [cleanToken, initialError, initialStatus, loadInvite, resolvedInvite, retryCount]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    setPasswordError('');
    setConfirmError('');
    setFormError(null);

    if (!password) {
      setPasswordError('Please enter a password.');
      return;
    }

    // Client-side match check: do not send any request to the server when passwords do not match.
    if (password !== confirmPassword) {
      setConfirmError(PASSWORD_MISMATCH_MESSAGE);
      return;
    }

    const submittedPassword = password;
    setSubmitting(true);

    try {
      await submitAccept(cleanToken, submittedPassword);
      setPassword('');
      setConfirmPassword('');
      if (onInviteAccepted) {
        await onInviteAccepted();
      } else {
        onGoToChat?.();
      }
    } catch (err) {
      setPassword('');
      setConfirmPassword('');
      if (err?.status === 404 || err?.code === 'INVITE_INVALID') {
        setStatus('invalid');
      } else if (
        err?.status === 422 ||
        err?.code === 'WEAK_PASSWORD' ||
        err?.code === 'INVALID_REQUEST'
      ) {
        // Keep the page open on weak password so the invite link stays usable.
        setPasswordError(err?.message || 'Password does not meet the requirements.');
      } else {
        setFormError({
          code: err?.code || 'SERVER_ERROR',
          message: err?.message || 'Could not create your account.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const displayName = inviteInfo?.name || inviteInfo?.username || '';

  return (
    <div className="login-layout">
      <section className="login-hero">
        <h1>
          Ask your team.
          <br />
          <span className="lime">Safely.</span>
        </h1>
        <p className="login-lead">
          An assistant that answers from your team&apos;s Slack and Jira, and never shows you, or
          the AI, more than it should.
        </p>
        <ul className="login-points">
          {INVITE_POINTS.map((point, idx) => (
            <li key={point.title} style={{ '--i': idx }}>
              <span className="login-point-icon" aria-hidden="true">
                <Icon name={point.icon} size={20} />
              </span>
              <span>
                <strong>{point.title}</strong>
                <span>{point.text}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <Card variant="large" className="login-card">
        {status === 'loading' && (
          <div className="invite-loading">
            <h2>Checking your invite</h2>
            <p className="section-note">Verifying your invitation link before account setup.</p>
            <Spinner label="Checking invite link…" />
          </div>
        )}

        {status === 'invalid' && (
          <div className="invite-invalid">
            <h2>Invite link unavailable</h2>
            <Banner
              tone="stop"
              icon="alert"
              role="alert"
              title="Invite link is not valid"
              text={INVITE_INVALID_MESSAGE}
            />
            <div className="invite-actions">
              {currentUser && onGoToChat ? (
                <Button variant="primary" onClick={onGoToChat}>
                  Go to Chat
                </Button>
              ) : (
                <Button variant="primary" onClick={() => onGoToLogin?.()}>
                  Go to Sign In
                </Button>
              )}
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="invite-error">
            <h2>Could not verify invite</h2>
            <ErrorBox
              code={loadError?.code || 'SERVER_ERROR'}
              message={loadError?.message || 'Could not verify this invite link.'}
              onRetry={() => {
                setStatus('loading');
                setRetryCount((n) => n + 1);
              }}
            />
          </div>
        )}

        {status === 'ready' && (
          <>
            <h2>{displayName ? `Welcome, ${displayName}` : 'Create your account'}</h2>
            <p className="section-note">
              {inviteInfo?.username
                ? `Your username is ${inviteInfo.username}. Set a password to get started.`
                : 'Set a password to finish activating your Agent Stack account.'}
            </p>

            {formError && <ErrorBox code={formError.code} message={formError.message} />}

            <form onSubmit={handleSubmit} className="login-form" noValidate>
              <Input
                id="invite-password"
                label="Password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (passwordError) setPasswordError('');
                }}
                hint={INVITE_PASSWORD_RULE}
                error={passwordError}
                disabled={submitting}
                required
              />

              <Input
                id="invite-confirm-password"
                label="Confirm password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (confirmError) setConfirmError('');
                }}
                error={confirmError}
                disabled={submitting}
                required
              />

              <Button type="submit" variant="primary" block disabled={submitting}>
                {submitting ? 'Creating account…' : 'Create account'}
              </Button>
            </form>

            <p className="section-note small-print">
              <Icon name="lock" size={14} /> Your invite link works once and signs you in right
              after your password is saved.
            </p>
          </>
        )}
      </Card>
    </div>
  );
}

export default Invite;
