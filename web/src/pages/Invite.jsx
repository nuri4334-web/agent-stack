import Icon from '../Icon';
import Banner from '../components/Banner';
import Button from '../components/Button';
import Card from '../components/Card';

/** Invite activation page skeleton (full invite verification & password setup completed in S5-06). */
export function Invite({ token = '', currentUser = null, onGoToLogin, onGoToChat }) {
  const hasToken = typeof token === 'string' && token.trim().length > 0;

  return (
    <div className="invite-layout">
      <Card variant="large" className="invite-card">
        <div className="invite-header">
          <span className="invite-icon" aria-hidden="true">
            <Icon name="shieldCheck" size={24} />
          </span>
          <div>
            <h1>Accept your invitation</h1>
            <p className="page-lead">
              Set up your Agent Stack account to ask questions from your team&apos;s channels safely.
            </p>
          </div>
        </div>

        {hasToken ? (
          <Banner
            tone="info"
            icon="info"
            title="Invitation link detected"
            text="Password setup and account activation from invite links will be enabled in the onboarding update (S5-06)."
          />
        ) : (
          <Banner
            tone="warn"
            icon="alert"
            title="Invitation link is incomplete"
            text="Open the full invite link sent by your administrator to activate your account."
          />
        )}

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
      </Card>
    </div>
  );
}

export default Invite;
