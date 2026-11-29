import { API_URL, getJiraConnectUrl, getSlackConnectUrl } from '../api';
import {
  getConnectErrorMessage,
  getConnectSuccessMessage,
  parseConnectQuery,
} from '../connectErrors';
import Icon from '../Icon';
import Banner from './Banner';
import Card from './Card';

/**
 * Displays OAuth connect feedback banners (?connected=... / ?connect_error=...)
 * and full-page Connect Slack / Connect Jira cards when either account is not linked.
 * Renders nothing when both Slack and Jira are linked and no notice is active.
 */
export function ConnectCard({
  currentUser = null,
  user = null,
  notice = null,
  connected = '',
  connectError = '',
  search = '',
  onDismissNotice,
  apiUrl = API_URL,
}) {
  const activeUser = currentUser || user;
  const needsSlack = Boolean(activeUser) && !activeUser.slack_linked;
  const needsJira = Boolean(activeUser) && !activeUser.jira_linked;

  let resolvedNotice = null;
  if (notice && notice.message) {
    resolvedNotice = notice;
  } else if (connected) {
    const msg = getConnectSuccessMessage(connected);
    if (msg) resolvedNotice = { tone: 'ok', provider: connected, code: '', message: msg };
  } else if (connectError) {
    const msg = getConnectErrorMessage(connectError);
    if (msg) resolvedNotice = { tone: 'stop', provider: '', code: connectError, message: msg };
  } else if (typeof search === 'string' && search) {
    resolvedNotice = parseConnectQuery(search).notice;
  }

  if (!needsSlack && !needsJira && !resolvedNotice) {
    return null;
  }

  const cardTitle =
    needsSlack && needsJira
      ? 'Connect your accounts'
      : needsSlack
        ? 'Connect Slack'
        : 'Connect Jira';

  const cardLead =
    needsSlack && needsJira
      ? 'Link Slack and Jira so the assistant can answer from channels and projects you can see.'
      : needsSlack
        ? 'Link your Slack account to ask questions about channels you are a member of.'
        : 'Link your Jira account to ask questions about projects you can view.';

  return (
    <div className="connect-stack" data-testid="connect-section">
      {resolvedNotice && (
        <Banner
          tone={resolvedNotice.tone === 'ok' ? 'ok' : 'stop'}
          icon={resolvedNotice.tone === 'ok' ? 'check' : 'alert'}
          role={resolvedNotice.tone === 'ok' ? 'status' : 'alert'}
          className="connect-notice-banner"
          data-testid="connect-notice"
          title={resolvedNotice.message}
        >
          {onDismissNotice && (
            <button
              type="button"
              className="link-button connect-dismiss"
              onClick={onDismissNotice}
            >
              Dismiss
            </button>
          )}
        </Banner>
      )}

      {(needsSlack || needsJira) && (
        <Card className="connect-card" data-testid="connect-card">
          <div className="connect-card-head">
            <h3>{cardTitle}</h3>
            <p className="section-note">{cardLead}</p>
          </div>

          <ul className="connect-list">
            {needsSlack && (
              <li className="connect-row">
                <span className="connect-row-icon" aria-hidden="true">
                  <Icon name="slack" size={20} />
                </span>
                <div className="connect-row-main">
                  <strong>Slack</strong>
                  <span>Required for asking about Slack channels with #.</span>
                </div>
                <a
                  href={getSlackConnectUrl(apiUrl)}
                  className="btn-primary btn-sm connect-action"
                  data-testid="connect-slack-link"
                >
                  Connect Slack
                </a>
              </li>
            )}

            {needsJira && (
              <li className="connect-row">
                <span className="connect-row-icon" aria-hidden="true">
                  <Icon name="link" size={20} />
                </span>
                <div className="connect-row-main">
                  <strong>Jira</strong>
                  <span>Required for asking about Jira projects with @.</span>
                </div>
                <a
                  href={getJiraConnectUrl(apiUrl)}
                  className="btn-primary btn-sm connect-action"
                  data-testid="connect-jira-link"
                >
                  Connect Jira
                </a>
              </li>
            )}
          </ul>
        </Card>
      )}
    </div>
  );
}

export default ConnectCard;
