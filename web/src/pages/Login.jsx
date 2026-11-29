import { useEffect, useState } from 'react';
import { login } from '../api';
import Icon from '../Icon';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorBox from '../components/ErrorBox';
import Input from '../components/Input';

const LOGIN_POINTS = [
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

/** Login error card: the server message plus a plain-language explanation. */
export function LoginNotice({ message = '', code = '', lockoutSecondsLeft = 0 }) {
  const isLockedOut = lockoutSecondsLeft > 0;
  if (!message && !isLockedOut) return null;
  const lockoutMinutes = Math.max(1, Math.ceil(lockoutSecondsLeft / 60));
  const shownMessage = isLockedOut
    ? `Too many attempts. Try again in ${lockoutMinutes} ${lockoutMinutes === 1 ? 'minute' : 'minutes'} (${lockoutSecondsLeft}s).`
    : message;
  const shownCode = isLockedOut ? 'TOO_MANY_ATTEMPTS' : code;
  return (
    <ErrorBox
      code={shownCode}
      message={shownMessage}
      tone={shownCode === 'UNAUTHENTICATED' ? 'neutral' : 'danger'}
    />
  );
}

/** Sign-in page with security overview panel and credential form. */
export function Login({
  onLoginSuccess,
  initialError = '',
  initialErrorCode = '',
  onClearInitialError,
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [loginErrorCode, setLoginErrorCode] = useState('');
  const [lockoutSecondsLeft, setLockoutSecondsLeft] = useState(0);

  // Countdown timer when login is rate-limited (HTTP 429)
  useEffect(() => {
    if (lockoutSecondsLeft <= 0) return undefined;
    const timer = setInterval(() => {
      setLockoutSecondsLeft((prev) => {
        if (prev <= 1) {
          setLoginError('');
          setLoginErrorCode('');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSecondsLeft]);

  const isLockedOut = lockoutSecondsLeft > 0;
  const displayedError = loginError || initialError;
  const displayedErrorCode = loginError ? loginErrorCode : initialErrorCode;

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmedUser = username.trim();
    const submittedPassword = password;
    // Always clear the password input immediately on submit
    setPassword('');

    if (!trimmedUser || !submittedPassword || loginBusy || isLockedOut) return;

    setLoginBusy(true);
    setLoginError('');
    setLoginErrorCode('');
    onClearInitialError?.();

    try {
      const user = await login(trimmedUser, submittedPassword);
      setUsername('');
      setLockoutSecondsLeft(0);
      onLoginSuccess?.(user);
    } catch (err) {
      if (err?.status === 429) {
        const seconds = err.retryAfterSeconds || 900;
        setLockoutSecondsLeft(seconds);
      }
      setLoginError(err?.message || 'Invalid username or password.');
      setLoginErrorCode(err?.code || 'INVALID_CREDENTIALS');
    } finally {
      setLoginBusy(false);
    }
  };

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
          {LOGIN_POINTS.map((point, idx) => (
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
        <h2>Sign In</h2>
        <p className="section-note">Sign in with your Agent Stack account to continue.</p>

        <LoginNotice
          message={displayedError}
          code={displayedErrorCode}
          lockoutSecondsLeft={lockoutSecondsLeft}
        />

        <form onSubmit={handleSubmit} className="login-form">
          <Input
            id="login-username"
            label="Username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={loginBusy || isLockedOut}
            required
          />

          <Input
            id="login-password"
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={loginBusy || isLockedOut}
            required
          />

          <Button
            type="submit"
            variant="primary"
            block
            disabled={loginBusy || isLockedOut || !username.trim() || !password}
          >
            {isLockedOut
              ? `Locked (${lockoutSecondsLeft}s)`
              : loginBusy
                ? 'Signing in…'
                : 'Sign In'}
          </Button>
        </form>

        <p className="section-note small-print">
          <Icon name="lock" size={14} /> You stay signed in for at most 8 hours. After 5 wrong
          passwords in 15 minutes, sign-in pauses for a while to stop people guessing.
        </p>
      </Card>
    </div>
  );
}

export default Login;
