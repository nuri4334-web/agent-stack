import Mascot from './Mascot';

/** Centered layout of the Login and Invite pages: mascot on top, one card below. */
export default function AuthShell({ pose = 'shield', className = '', footer = null, children }) {
  return (
    <div className={['auth-shell', className].filter(Boolean).join(' ')}>
      <Mascot pose={pose} size={190} backdrop />
      <div className="auth-card">{children}</div>
      {footer}
    </div>
  );
}
