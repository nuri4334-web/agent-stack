import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  API_URL,
  askQuestion,
  getAdminAccounts,
  getAdminAiCalls,
  getAdminChannels,
  getAdminDetector,
  getAdminDetectorScores,
  getAdminFlagged,
  getAdminEvents,
  getAdminMaskedTexts,
  getAdminSessions,
  getAdminSlackSync,
  getChannels,
  getCurrentUser,
  login,
  logout,
  startAdminSlackSync,
} from './api';
import {
  CHANNEL_PICKER_HINT,
  EMPTY_MASKED_TEXTS_MESSAGE,
  FORBIDDEN_MASKED_TEXTS_MESSAGE,
  MASKED_TEXT_PREVIEW_LENGTH,
  SECRET_ALARM_WARNING,
  applyChannelSelection,
  canSubmitQuestion,
  filterChannels,
  formatMaskedKinds,
  formatMaskedTextKind,
  getActiveChannelQuery,
  getDisplayedQuestion,
  getEventKey,
  getMaskedTextKey,
  getSuspiciousWarning,
  groupEventsByRequestId,
  isSuspiciousMaskedTextKind,
  normalizeChannelList,
  normalizeSecuritySummary,
  tokenizeQuestionChannels,
  truncateMaskedText,
} from './security';
import {
  ALARM_EXPLANATION,
  NO_ACCESS_EXPLANATION,
  REMOVED_LIST_NOTE,
  buildVerdict,
  flaggedFromMaskedTexts,
  formatKindCounts,
  normalizeFlagged,
  removedMessagesOf,
  sourcesNote,
  stepLabel,
  suspiciousExplanation,
  wasAiCalled,
} from './explain';
import {
  ErrorExplanation,
  HowItWorks,
  MaskedText,
  ReasonNote,
  RequestExplanation,
  SafetyJourney,
  SafetyJourneyWaiting,
  SecurityChecklist,
  VerdictCard,
} from './SecurityExplain';
import {
  AdminSidebar,
  AiUsageTab,
  ChannelsTab,
  DetectorTab,
  FlaggedTab,
  OverviewTab,
  PeopleTab,
  RequestDetail,
  ResourceState,
  SyncTab,
} from './AdminViews';
import Icon from './Icon';
import ThemeToggle from './ThemeToggle';
import { useAdminResource } from './useMotion';

function formatLocalTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const DECISION_TITLES = {
  passed: 'The step passed',
  stopped: 'The step stopped the request',
  ok: 'The sync finished',
  error: 'An error happened',
};

function renderDecisionBadge(decision, alarm = false) {
  const isStopped = decision === 'stopped' || decision === 'error';
  return (
    <span className="decision-cell">
      <span
        className={`badge ${isStopped ? 'badge-danger' : 'badge-success'}`}
        title={DECISION_TITLES[decision] || ''}
      >
        {decision}
      </span>
      {alarm === true && <span className="alarm-badge">ALARM</span>}
    </span>
  );
}

function rowClass(isStopped, isAlarm, extra = '') {
  const tone = isStopped ? 'row-stopped' : isAlarm ? 'row-alarm' : '';
  return [tone, extra].filter(Boolean).join(' ') || undefined;
}

function MaskedKindsCell({ maskedKinds }) {
  const kindsText = formatMaskedKinds(maskedKinds);
  if (!kindsText) return <td className="muted">—</td>;
  return (
    <td>
      <span className="mono">{kindsText}</span>
      <span className="cell-note">
        {formatKindCounts(maskedKinds)}
      </span>
    </td>
  );
}

function EventsTableHead() {
  return (
    <thead>
      <tr>
        <th title="Local time of the event">Time</th>
        <th title="Same as the request ID on the chat screen">Request ID</th>
        <th title="User name; empty when the identity is unknown">Person</th>
        <th title="Only the channel name, never message text">Channel</th>
        <th title="Step of the security gateway">Step</th>
        <th title="passed: the step passed · stopped: the step stopped the request">Decision</th>
        <th title="Why the step stopped, with an explanation">Reason Code</th>
        <th>Duration (ms)</th>
        <th title="Messages / links removed / masked / suspicious">Counts (Msg / Blk / Msk / Susp)</th>
        <th title="Only kinds and counts, never values">Masked Kinds</th>
      </tr>
    </thead>
  );
}

function formatDuration(ms) {
  return typeof ms === 'number' ? `${ms.toFixed(2)} ms` : '—';
}

export function SecurityEventsTable({
  events,
  groupByRequest = false,
  expandedRequests = {},
  onToggleExpand,
  onOpenRequest,
}) {
  const groupedEvents = groupByRequest ? groupEventsByRequestId(events) : [];

  return (
    <div className="table-container">
      <table className="events-table">
        <EventsTableHead />
        <tbody>
          {!groupByRequest
            ? events.map((ev) => {
                const isStopped = ev.decision === 'stopped' || ev.decision === 'error';
                const isAlarm = ev.alarm === true;
                return (
                  <tr
                    key={getEventKey(ev)}
                    data-alarm={isAlarm ? 'true' : 'false'}
                    className={rowClass(isStopped, isAlarm)}
                  >
                    <td className="nowrap">{formatLocalTime(ev.created_at)}</td>
                    <td className="mono nowrap">{ev.request_id || '—'}</td>
                    <td className="strong">{ev.person || '—'}</td>
                    <td className="mono nowrap">{ev.channel ? `#${ev.channel}` : '—'}</td>
                    <td className="nowrap">
                      <span className="mono">{ev.step}</span>
                      <span className="cell-note">{stepLabel(ev.step)}</span>
                    </td>
                    <td>{renderDecisionBadge(ev.decision, isAlarm)}</td>
                    <td>
                      <span className={`mono ${isStopped ? 'text-danger' : ''}`}>
                        {ev.reason_code || '—'}
                      </span>
                      <ReasonNote code={ev.reason_code} decision={ev.decision} />
                    </td>
                    <td className="mono nowrap">{formatDuration(ev.duration_ms)}</td>
                    <td className="mono nowrap">
                      {ev.message_count} / {ev.blocked_count} / {ev.masked_count} /{' '}
                      {ev.suspicious_count}
                    </td>
                    <MaskedKindsCell maskedKinds={ev.masked_kinds} />
                  </tr>
                );
              })
            : groupedEvents.map((group) => {
                const isStopped = group.decision === 'stopped' || group.decision === 'error';
                const isAlarm = group.alarm === true;
                const expandKey = group.request_id || group.groupKey;
                const isExpanded = Boolean(expandedRequests[expandKey]);
                const toggle = onToggleExpand ? () => onToggleExpand(expandKey) : undefined;
                return (
                  <Fragment key={group.groupKey}>
                    <tr
                      data-alarm={isAlarm ? 'true' : 'false'}
                      className={rowClass(isStopped, isAlarm, 'row-expandable')}
                      onClick={toggle}
                      onKeyDown={
                        toggle
                          ? (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggle();
                              }
                            }
                          : undefined
                      }
                      tabIndex={toggle ? 0 : undefined}
                      aria-expanded={isExpanded}
                    >
                      <td className="nowrap">{formatLocalTime(group.latest_at)}</td>
                      <td className="mono nowrap">
                        <span className="expander" aria-hidden="true">
                          {isExpanded ? '▾' : '▸'}
                        </span>
                        {group.request_id || '—'}
                      </td>
                      <td className="strong">{group.person || '—'}</td>
                      <td className="mono nowrap">{group.channel ? `#${group.channel}` : '—'}</td>
                      <td className="nowrap">
                        {group.steps.length > 1 ? (
                          `${group.steps.length} steps`
                        ) : (
                          <>
                            <span className="mono">{group.steps[0]?.step}</span>
                            <span className="cell-note">{stepLabel(group.steps[0]?.step)}</span>
                          </>
                        )}
                      </td>
                      <td>{renderDecisionBadge(group.decision, isAlarm)}</td>
                      <td>
                        <span className={`mono ${isStopped ? 'text-danger' : ''}`}>
                          {group.reason_code || '—'}
                        </span>
                        <ReasonNote code={group.reason_code} decision={group.decision} />
                      </td>
                      <td className="mono nowrap">{group.duration_ms.toFixed(2)} ms</td>
                      <td className="mono nowrap">
                        {group.message_count} / {group.blocked_count} / {group.masked_count} /{' '}
                        {group.suspicious_count}
                      </td>
                      <MaskedKindsCell maskedKinds={group.masked_kinds} />
                    </tr>
                    {isExpanded && (
                      <tr className="row-detail">
                        <td colSpan={10}>
                          <RequestExplanation group={group} />
                          {onOpenRequest && group.request_id && (
                            <button
                              type="button"
                              className="link-button row-open-request"
                              onClick={() => onOpenRequest(group.request_id)}
                            >
                              Open the full request page →
                            </button>
                          )}
                        </td>
                      </tr>
                    )}
                    {isExpanded &&
                      group.steps.length > 1 &&
                      group.steps.map((stepEv) => {
                        const stepStopped =
                          stepEv.decision === 'stopped' || stepEv.decision === 'error';
                        const stepAlarm = stepEv.alarm === true;
                        return (
                          <tr
                            key={getEventKey(stepEv)}
                            data-alarm={stepAlarm ? 'true' : 'false'}
                            className={rowClass(stepStopped, stepAlarm, 'row-step')}
                          >
                            <td className="nowrap step-indent">
                              {formatLocalTime(stepEv.created_at)}
                            </td>
                            <td className="mono nowrap">↳ step</td>
                            <td>{stepEv.person || '—'}</td>
                            <td className="mono nowrap">
                              {stepEv.channel ? `#${stepEv.channel}` : '—'}
                            </td>
                            <td className="nowrap">
                              <span className="mono strong">{stepEv.step}</span>
                              <span className="cell-note">{stepLabel(stepEv.step)}</span>
                            </td>
                            <td>{renderDecisionBadge(stepEv.decision, stepAlarm)}</td>
                            <td>
                              <span className="mono">{stepEv.reason_code || '—'}</span>
                              <ReasonNote code={stepEv.reason_code} decision={stepEv.decision} />
                            </td>
                            <td className="mono nowrap">{formatDuration(stepEv.duration_ms)}</td>
                            <td className="mono nowrap">
                              {stepEv.message_count} / {stepEv.blocked_count} /{' '}
                              {stepEv.masked_count} / {stepEv.suspicious_count}
                            </td>
                            <MaskedKindsCell maskedKinds={stepEv.masked_kinds} />
                          </tr>
                        );
                      })}
                  </Fragment>
                );
              })}
        </tbody>
      </table>
    </div>
  );
}

function renderMaskedKindBadge(kind) {
  const isSuspicious = isSuspiciousMaskedTextKind(kind);
  const label = formatMaskedTextKind(kind);
  return (
    <span
      className={
        isSuspicious
          ? 'badge badge-warning masked-kind-badge masked-kind-suspicious'
          : 'badge badge-neutral masked-kind-badge masked-kind-sent'
      }
      data-kind={kind || ''}
      data-suspicious={isSuspicious ? 'true' : 'false'}
      title={
        isSuspicious
          ? 'Removed because it contained hidden instructions; never sent to the AI.'
          : 'The masked text that was sent to the AI.'
      }
    >
      {label}
    </span>
  );
}

export function MaskedTextsTable({ items = [], expandedItems = {}, onToggleExpand }) {
  if (!Array.isArray(items) || items.length === 0) {
    return <div className="meta-box empty-state">{EMPTY_MASKED_TEXTS_MESSAGE}</div>;
  }

  return (
    <div className="table-container">
      <table className="events-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Request ID</th>
            <th>Kind</th>
            <th>Channel</th>
            <th>Text</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => {
            const itemKey = getMaskedTextKey(item, idx);
            const isSuspicious = isSuspiciousMaskedTextKind(item.kind);
            const isExpanded = Boolean(
              expandedItems?.[itemKey] ||
                (item.request_id && expandedItems?.[item.request_id]),
            );
            const { displayText, isTruncated, canToggle } = truncateMaskedText(
              item.text,
              MASKED_TEXT_PREVIEW_LENGTH,
              isExpanded,
            );
            return (
              <tr
                key={itemKey}
                className={
                  isSuspicious
                    ? 'masked-text-row suspicious-row row-warning'
                    : 'masked-text-row'
                }
                data-suspicious={isSuspicious ? 'true' : 'false'}
                data-kind={item.kind || ''}
                onClick={
                  canToggle && onToggleExpand ? () => onToggleExpand(itemKey) : undefined
                }
                style={{ cursor: canToggle ? 'pointer' : 'default' }}
              >
                <td className="nowrap">{formatLocalTime(item.created_at)}</td>
                <td className="mono nowrap">{item.request_id || '—'}</td>
                <td className="nowrap">{renderMaskedKindBadge(item.kind)}</td>
                <td className="nowrap">
                  <span className="mono">{item.channel ? `#${item.channel}` : '—'}</span>
                  {isSuspicious && item.author && (
                    <span className="cell-note">by {item.author}</span>
                  )}
                </td>
                <td
                  className="masked-text-cell"
                  data-truncated={isTruncated ? 'true' : 'false'}
                  data-expanded={isExpanded ? 'true' : 'false'}
                  onClick={
                    canToggle && onToggleExpand
                      ? (e) => {
                          e.stopPropagation();
                          onToggleExpand(itemKey);
                        }
                      : undefined
                  }
                >
                  {displayText}
                  {isSuspicious && typeof item.score === 'number' && (
                    <span className="cell-note">
                      Suspicion score {item.score.toFixed(2)} (the detector removes messages from 0.50)
                    </span>
                  )}
                  {canToggle && (
                    <span className="cell-note">
                      {isExpanded ? 'Click to collapse' : 'Click to see all'}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ChatAnswerView({ answerData }) {
  if (!answerData) return null;

  const isNoAccess = answerData.status === 'no_access';
  const sources = Array.isArray(answerData.sources) ? answerData.sources : [];
  const security = normalizeSecuritySummary(answerData.security);
  const suspiciousWarning = getSuspiciousWarning(security);
  const removedMessages = removedMessagesOf(answerData);
  const aiCalled = wasAiCalled(answerData);
  const verdict = buildVerdict(answerData);

  return (
    <div className="answer-view" key={answerData.request_id}>
      {security.alarm && (
        <VerdictCard
          tone="stop"
          icon="alert"
          pulse
          className="alarm-warning-box"
          role="alert"
          title={SECRET_ALARM_WARNING}
          text={ALARM_EXPLANATION}
        />
      )}

      {suspiciousWarning && (
        <VerdictCard
          tone="warn"
          icon="shield"
          className="suspicious-warning-box"
          role="alert"
          title={suspiciousWarning}
          text={suspiciousExplanation(!aiCalled)}
        >
          {removedMessages.length > 0 && (
            <>
              <ul className="removed-list" aria-label="Messages not sent to the AI">
                {removedMessages.map((m, idx) => (
                  <li key={m.key} className="removed-item" style={{ '--i': idx }}>
                    <Icon name="eyeOff" size={15} />
                    <span className="removed-author">{m.author}</span>
                    <span className="removed-where">
                      {m.source === 'jira' ? m.channel : `#${m.channel}`}
                    </span>
                    <span className="removed-time">{formatLocalTime(m.time)}</span>
                    <span className="removed-tag">Not sent to the AI</span>
                  </li>
                ))}
              </ul>
              <p className="removed-note">{REMOVED_LIST_NOTE}</p>
            </>
          )}
        </VerdictCard>
      )}

      {verdict && <VerdictCard tone={verdict.tone} title={verdict.title} text={verdict.text} role="status" />}

      {isNoAccess ? (
        <VerdictCard
          tone="dark"
          icon="lock"
          className="no-access-box"
          role="status"
          title={
            <>
              <strong>Access Restricted: </strong>
              {answerData.answer}
            </>
          }
          text={NO_ACCESS_EXPLANATION}
        />
      ) : (
        <div className="answer-bubble">
          <span className="answer-avatar" aria-hidden="true">
            <Icon name="sparkle" size={18} />
          </span>
          <div className="answer-text">
            <MaskedText text={answerData.answer} />
          </div>
        </div>
      )}

      <section className="answer-section">
        <h4>Safety checks</h4>
        <SafetyJourney answerData={answerData} />
      </section>

      <section className="answer-section">
        <h4>Messages It Is Based On (Sources)</h4>
        <p className="section-note">{sourcesNote(answerData)}</p>
        {sources.length === 0 ? (
          <div className="muted small">No sources</div>
        ) : (
          <ul className="sources-list">
            {sources.map((s, idx) => (
              <li key={s.id} className="source-item" style={{ '--i': idx }}>
                <div className="source-meta">
                  <span className="source-channel">#{s.channel}</span>
                  <span className="strong">{s.author}</span>
                  <span className="muted">{formatLocalTime(s.time)}</span>
                </div>
                <div className="source-text">
                  <MaskedText text={s.text} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <details className="answer-details">
        <summary>
          <Icon name="chevron" size={16} className="details-chevron" />
          What each safety check did
        </summary>
        <SecurityChecklist answerData={answerData} />
      </details>

      <p className="tech-footer">
        <span className="summary-counts">
          Blocked: {security.blocked} | Masked: {security.masked} | Suspicious:{' '}
          {security.suspicious}
        </span>
        {answerData.request_id && <span> · Request ID {answerData.request_id}</span>}
      </p>
    </div>
  );
}

/** Login error card: the server message plus an explanation. */
export function LoginNotice({ message, code, lockoutSecondsLeft = 0 }) {
  const isLockedOut = lockoutSecondsLeft > 0;
  if (!message && !isLockedOut) return null;
  const lockoutMinutes = Math.max(1, Math.ceil(lockoutSecondsLeft / 60));
  const shownMessage = isLockedOut
    ? `Too many attempts. Try again in ${lockoutMinutes} ${lockoutMinutes === 1 ? 'minute' : 'minutes'} (${lockoutSecondsLeft}s).`
    : message;
  const shownCode = isLockedOut ? 'TOO_MANY_ATTEMPTS' : code;
  return (
    <ErrorExplanation
      code={shownCode}
      message={shownMessage}
      tone={shownCode === 'UNAUTHENTICATED' ? 'neutral' : 'danger'}
    />
  );
}

const LOGIN_POINTS = [
  { icon: 'lock', title: 'Only what you may see', text: 'Answers come only from channels you are a member of.' },
  { icon: 'eyeOff', title: 'Secrets never reach the AI', text: 'Keys, passwords and personal data are hidden first.' },
  { icon: 'shieldCheck', title: 'Seven checks, every time', text: 'Each question is checked before and after the AI.' },
];

export default function App() {
  // Session state (kept only in React memory, never in localStorage/sessionStorage)
  const [currentUser, setCurrentUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);

  // Page navigation: 'login' | 'chat' | 'panel'
  const [activePage, setActivePage] = useState('login');
  const [profileOpen, setProfileOpen] = useState(false);

  // Login form state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [loginErrorCode, setLoginErrorCode] = useState('');
  const [lockoutSecondsLeft, setLockoutSecondsLeft] = useState(0);

  // Chat flow state
  const [question, setQuestion] = useState('');
  const [sentQuestion, setSentQuestion] = useState('');
  const [typing, setTyping] = useState(false);
  const [answerData, setAnswerData] = useState(null);
  const [errorInfo, setErrorInfo] = useState(null);

  // Channel picker state (S4-11)
  const [channels, setChannels] = useState([]);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const [pickerDismissed, setPickerDismissed] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const submittingRef = useRef(false);
  const questionInputRef = useRef(null);
  const cursorPosRef = useRef(0);

  // Security pages state (S2-09 / S4-13 and the proposed admin endpoints)
  const [adminTab, setAdminTab] = useState('overview');
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [requestBackTab, setRequestBackTab] = useState('overview');
  const [adminReload, setAdminReload] = useState(0);
  const [syncBusy, setSyncBusy] = useState(false);
  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState('');
  const [eventsErrorCode, setEventsErrorCode] = useState('');
  const [groupByRequest, setGroupByRequest] = useState(true);
  const [expandedRequests, setExpandedRequests] = useState({});
  const [maskedTexts, setMaskedTexts] = useState([]);
  const [maskedTextsLoading, setMaskedTextsLoading] = useState(false);
  const [maskedTextsError, setMaskedTextsError] = useState('');
  const [maskedTextsErrorCode, setMaskedTextsErrorCode] = useState('');
  const [expandedMaskedTexts, setExpandedMaskedTexts] = useState({});

  const isAdmin = currentUser?.role === 'admin';

  const showLoginNotice = (message, code = '') => {
    setLoginError(message);
    setLoginErrorCode(code);
  };

  const handleSessionLost = useCallback(() => {
    setCurrentUser(null);
    setChannels([]);
    setChannelsLoaded(false);
    setEvents([]);
    setMaskedTexts([]);
    setExpandedMaskedTexts({});
    setLoginError('Please sign in.');
    setLoginErrorCode('UNAUTHENTICATED');
    setActivePage('login');
  }, []);

  const adminEnabled = Boolean(isAdmin && activePage === 'panel');
  const resourceOptions = { enabled: adminEnabled, reloadKey: adminReload, onUnauthorized: handleSessionLost };
  const aiCalls = useAdminResource(() => getAdminAiCalls(50), resourceOptions);
  const channelsInfo = useAdminResource(getAdminChannels, resourceOptions);
  const accounts = useAdminResource(getAdminAccounts, resourceOptions);
  const sessions = useAdminResource(getAdminSessions, resourceOptions);
  const slackSync = useAdminResource(getAdminSlackSync, resourceOptions);
  const detector = useAdminResource(getAdminDetector, resourceOptions);
  const flagged = useAdminResource(() => getAdminFlagged('all', 100), resourceOptions);
  // Until the server has /api/admin/flagged (S5-02): the detector's removed messages from masked-texts.
  const flaggedFallback = flagged.status === 'unavailable';
  const flaggedItems =
    flagged.status === 'ok'
      ? normalizeFlagged(flagged.data)
      : flaggedFallback
        ? flaggedFromMaskedTexts(maskedTexts)
        : [];
  const detectorScores = useAdminResource(() => getAdminDetectorScores(selectedRequest), {
    enabled: adminEnabled && adminTab === 'request' && Boolean(selectedRequest),
    reloadKey: `${adminReload}:${selectedRequest}`,
    onUnauthorized: handleSessionLost,
  });

  // Check active session on startup
  useEffect(() => {
    let cancelled = false;
    async function checkSession() {
      try {
        const user = await getCurrentUser();
        if (cancelled) return;
        if (user) {
          setCurrentUser(user);
          setActivePage('chat');
        } else {
          setCurrentUser(null);
          setActivePage('login');
        }
      } catch {
        if (!cancelled) {
          setCurrentUser(null);
          setActivePage('login');
        }
      } finally {
        if (!cancelled) {
          setCheckingSession(false);
        }
      }
    }
    checkSession();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fetch accessible channels once when the user is signed in (K1)
  useEffect(() => {
    if (!currentUser) {
      return undefined;
    }
    let cancelled = false;
    async function loadChannels() {
      try {
        const list = await getChannels();
        if (!cancelled) {
          setChannels(normalizeChannelList(list));
          setChannelsLoaded(true);
        }
      } catch {
        if (!cancelled) {
          setChannels([]);
          setChannelsLoaded(false);
        }
      }
    }
    loadChannels();
    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  // Countdown timer when login is locked (HTTP 429)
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

  const loadAdminEvents = useCallback(async () => {
    setEventsLoading(true);
    setEventsError('');
    setEventsErrorCode('');
    try {
      const list = await getAdminEvents(50);
      setEvents(list);
    } catch (err) {
      if (err?.status === 401) {
        handleSessionLost();
        return;
      }
      if (err?.status === 403) {
        setEvents([]);
        setEventsError('Admins only.');
        setEventsErrorCode('FORBIDDEN');
        return;
      }
      setEventsError(err?.message || 'Could not load security events.');
      setEventsErrorCode(err?.code || 'SERVER_ERROR');
    } finally {
      setEventsLoading(false);
    }
  }, [handleSessionLost]);

  const loadAdminMaskedTexts = useCallback(async () => {
    setMaskedTextsLoading(true);
    setMaskedTextsError('');
    setMaskedTextsErrorCode('');
    try {
      const list = await getAdminMaskedTexts(50);
      setMaskedTexts(list);
    } catch (err) {
      if (err?.status === 401) {
        handleSessionLost();
        return;
      }
      if (err?.status === 403) {
        setMaskedTexts([]);
        setMaskedTextsError(err?.message || FORBIDDEN_MASKED_TEXTS_MESSAGE);
        setMaskedTextsErrorCode('FORBIDDEN');
        return;
      }
      setMaskedTextsError(err?.message || 'Could not load masked texts.');
      setMaskedTextsErrorCode(err?.code || 'SERVER_ERROR');
    } finally {
      setMaskedTextsLoading(false);
    }
  }, [handleSessionLost]);

  const refreshSecurityPanel = useCallback(() => {
    loadAdminEvents();
    loadAdminMaskedTexts();
    setAdminReload((n) => n + 1);
  }, [loadAdminEvents, loadAdminMaskedTexts]);

  const openAdminTab = (tab) => {
    setAdminTab(tab);
    window.scrollTo(0, 0);
  };

  const openRequest = (requestId) => {
    if (!requestId) return;
    if (adminTab !== 'request') setRequestBackTab(adminTab);
    setSelectedRequest(requestId);
    setAdminTab('request');
    window.scrollTo(0, 0);
  };

  const adminCounts = {
    activity: events.length ? groupEventsByRequestId(events).length : undefined,
    ai: aiCalls.status === 'ok' ? aiCalls.data.length : undefined,
    flagged: flaggedItems.length || undefined,
    masked: maskedTexts.length || undefined,
    detector: detector.status === 'ok' ? (detector.data?.status === 'ready' ? 'Ready' : 'Down') : undefined,
    channels: channelsInfo.status === 'ok' ? channelsInfo.data.length : undefined,
    people: accounts.status === 'ok' ? accounts.data.length : undefined,
  };

  const openSecurityPanel = () => {
    setActivePage('panel');
    refreshSecurityPanel();
  };

  const handleSlackSync = async () => {
    if (syncBusy) return;
    setSyncBusy(true);
    try {
      await startAdminSlackSync();
      await new Promise((resolve) => setTimeout(resolve, 2600));
    } catch (err) {
      if (err?.status === 401) {
        handleSessionLost();
        return;
      }
    } finally {
      setSyncBusy(false);
      setAdminReload((n) => n + 1);
    }
  };

  const isLockedOut = lockoutSecondsLeft > 0;

  const handleLogin = async (e) => {
    e.preventDefault();
    const trimmedUser = username.trim();
    const submittedPassword = password;
    // Always clear the password input immediately on submit
    setPassword('');

    if (!trimmedUser || !submittedPassword || loginBusy || isLockedOut) return;

    setLoginBusy(true);
    showLoginNotice('');

    try {
      const user = await login(trimmedUser, submittedPassword);
      setCurrentUser(user);
      setUsername('');
      setSentQuestion('');
      setAnswerData(null);
      setErrorInfo(null);
      setEvents([]);
      setEventsError('');
      setEventsErrorCode('');
      setMaskedTexts([]);
      setMaskedTextsError('');
      setMaskedTextsErrorCode('');
      setExpandedMaskedTexts({});
      setLockoutSecondsLeft(0);
      setAdminTab('overview');
      setActivePage('chat');
    } catch (err) {
      if (err?.status === 429) {
        const seconds = err.retryAfterSeconds || 900;
        setLockoutSecondsLeft(seconds);
      }
      showLoginNotice(
        err?.message || 'Invalid username or password.',
        err?.code || 'INVALID_CREDENTIALS',
      );
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    setProfileOpen(false);
    await logout();
    cursorPosRef.current = 0;
    setCurrentUser(null);
    setChannels([]);
    setChannelsLoaded(false);
    setQuestion('');
    setCursorPos(0);
    setPickerDismissed(false);
    setHighlightedIndex(0);
    setSentQuestion('');
    setAnswerData(null);
    setErrorInfo(null);
    setEvents([]);
    setEventsError('');
    setEventsErrorCode('');
    setMaskedTexts([]);
    setMaskedTextsError('');
    setMaskedTextsErrorCode('');
    setExpandedMaskedTexts({});
    showLoginNotice('');
    setActivePage('login');
  };

  const effectiveChannels = currentUser ? channels : [];
  const activeChannelQuery = getActiveChannelQuery(question, cursorPos);
  const filteredChannels =
    activeChannelQuery && channelsLoaded
      ? filterChannels(effectiveChannels, activeChannelQuery.query)
      : [];
  const isPickerOpen = Boolean(
    currentUser &&
      channelsLoaded &&
      activeChannelQuery &&
      !pickerDismissed &&
      filteredChannels.length > 0,
  );
  const safeHighlightedIndex =
    filteredChannels.length > 0
      ? Math.min(highlightedIndex, filteredChannels.length - 1)
      : 0;
  const questionSegments = tokenizeQuestionChannels(question, effectiveChannels);
  const hasUnknownChannel = questionSegments.some((s) => s.color === 'red');

  const handleQuestionChange = (e) => {
    const nextValue = e.target.value;
    const rawSelection = e.target.selectionStart;
    const nextCursor =
      typeof rawSelection === 'number' && rawSelection > 0
        ? rawSelection
        : nextValue.length;
    cursorPosRef.current = nextCursor;
    setQuestion(nextValue);
    setCursorPos(nextCursor);
    setPickerDismissed(false);
    setHighlightedIndex(0);
  };

  const handleSelectChannel = (channelName) => {
    const currentCursor = cursorPosRef.current || question.length;
    const active = getActiveChannelQuery(question, currentCursor);
    if (!active) return;
    const cleaned = channelName.trim().replace(/^#+/, '').toLowerCase();
    const nextValue = applyChannelSelection(question, cleaned, currentCursor);
    const nextCursor = active.start + cleaned.length + 2;
    cursorPosRef.current = nextCursor;
    setQuestion(nextValue);
    setCursorPos(nextCursor);
    setPickerDismissed(false);
    setHighlightedIndex(0);
    questionInputRef.current?.focus();
  };

  const handleQuestionKeyDown = (e) => {
    if (!isPickerOpen) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % filteredChannels.length);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex(
        (prev) => (prev - 1 + filteredChannels.length) % filteredChannels.length,
      );
      return;
    }

    if (e.key === 'Enter') {
      const selected = filteredChannels[safeHighlightedIndex];
      if (selected) {
        e.preventDefault();
        handleSelectChannel(selected);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setPickerDismissed(true);
    }
  };

  const sendQuestion = async (e) => {
    e.preventDefault();
    if (!canSubmitQuestion(question, typing || submittingRef.current)) return;

    submittingRef.current = true;
    const trimmed = question.trim();

    cursorPosRef.current = 0;
    setSentQuestion(trimmed);
    setQuestion('');
    setCursorPos(0);
    setPickerDismissed(false);
    setHighlightedIndex(0);
    setTyping(true);
    setAnswerData(null);
    setErrorInfo(null);

    try {
      const result = await askQuestion(trimmed);
      if (result?.security?.alarm === true) {
        setSentQuestion('[REDACTED]');
      }
      setAnswerData(result);
    } catch (err) {
      if (err?.status === 401) {
        setCurrentUser(null);
        setChannels([]);
        setChannelsLoaded(false);
        showLoginNotice('Please sign in.', 'UNAUTHENTICATED');
        setActivePage('login');
        return;
      }
      setErrorInfo({
        status: err?.status || 0,
        code: err?.code || 'ERROR',
        message: err?.message || 'Could not reach the server.',
      });
    } finally {
      submittingRef.current = false;
      setTyping(false);
    }
  };

  const toggleRequestExpand = (key) => {
    setExpandedRequests((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const toggleMaskedTextExpand = (itemKey) => {
    setExpandedMaskedTexts((prev) => ({
      ...prev,
      [itemKey]: !prev[itemKey],
    }));
  };

  const security = normalizeSecuritySummary(answerData?.security);
  const displayedQuestion = getDisplayedQuestion(sentQuestion, security);
  const displayName = currentUser?.name || currentUser?.username || '';
  const avatarText = (displayName || 'U').slice(0, 2).toUpperCase();
  const showLogin = !currentUser || activePage === 'login';
  const showPanel = !showLogin && activePage === 'panel';

  return (
    <div className="app">
      {/* Top Bar */}
      <header className="navbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="shieldCheck" size={20} />
          </span>
          <span className="brand-name">Agent Stack</span>
        </div>

        {currentUser && !showLogin ? (
          <>
            <nav className="segmented nav-segmented" aria-label="Pages">
              <button
                type="button"
                className={`segment nav-link ${activePage === 'chat' ? 'segment-active active' : ''}`}
                onClick={() => setActivePage('chat')}
              >
                <Icon name="chat" size={16} />
                Chat
              </button>
              {isAdmin && (
                <button
                  type="button"
                  className={`segment nav-link ${activePage === 'panel' ? 'segment-active active' : ''}`}
                  onClick={openSecurityPanel}
                >
                  <Icon name="shield" size={16} />
                  Security
                </button>
              )}
            </nav>

            <ThemeToggle />

            {/* Profile & Sign Out Dropdown */}
            <div className="profile-wrapper">
              <button
                className="profile-pill"
                onClick={() => setProfileOpen(!profileOpen)}
                aria-expanded={profileOpen}
              >
                <span className="avatar">{avatarText}</span>
                <span className="profile-text">
                  <span className="profile-name">{displayName}</span>
                  <span className="profile-role">
                    {currentUser.role === 'admin' ? 'Admin' : 'User'}
                    {currentUser.slack_linked === false ? ' · no Slack' : ''}
                  </span>
                </span>
              </button>

              {profileOpen && (
                <div className="popover">
                  <div className="popover-note">
                    Signed in as <strong>{currentUser.username}</strong>
                  </div>
                  <p className="popover-help">
                    {currentUser.slack_linked === false
                      ? 'Your account has no linked Slack account, so channel questions get no answer.'
                      : 'A session lasts at most 8 hours and is deleted on the server when you sign out.'}
                  </p>
                  <button className="popover-btn" onClick={handleLogout}>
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

      <main className={`container ${showPanel ? 'container-wide' : ''}`}>
        {checkingSession ? (
          <div className="card">
            <p className="muted">Checking session…</p>
          </div>
        ) : showLogin ? (
          /* PAGE 1: LOGIN */
          <div className="login-layout">
            <section className="login-hero">
              <h1>
                Ask your team.
                <br />
                <span className="lime">Safely.</span>
              </h1>
              <p className="login-lead">
                An assistant that answers from your Slack, and never shows you, or the AI, more
                than it should.
              </p>
              <ul className="login-points">
                {LOGIN_POINTS.map((point, idx) => (
                  <li key={point.title} style={{ '--i': idx }}>
                    <span className="login-point-icon">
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

            <section className="card login-card">
              <h2>Sign In</h2>
              <p className="section-note">Sign in with your Agent Stack account to continue.</p>

              <LoginNotice
                message={loginError}
                code={loginErrorCode}
                lockoutSecondsLeft={lockoutSecondsLeft}
              />

              <form onSubmit={handleLogin} className="login-form">
                <div className="field">
                  <label htmlFor="login-username">Username</label>
                  <input
                    id="login-username"
                    type="text"
                    className="text-input"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={loginBusy || isLockedOut}
                    required
                  />
                </div>

                <div className="field">
                  <label htmlFor="login-password">Password</label>
                  <input
                    id="login-password"
                    type="password"
                    className="text-input"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={loginBusy || isLockedOut}
                    required
                  />
                </div>

                <button
                  type="submit"
                  className="btn-primary btn-block"
                  disabled={loginBusy || isLockedOut || !username.trim() || !password}
                >
                  {isLockedOut
                    ? `Locked (${lockoutSecondsLeft}s)`
                    : loginBusy
                      ? 'Signing in…'
                      : 'Sign In'}
                </button>
              </form>
              <p className="section-note small-print">
                <Icon name="lock" size={14} /> You stay signed in for at most 8 hours. After 5 wrong
                passwords in 15 minutes, sign-in pauses for a while to stop people guessing.
              </p>
            </section>
          </div>
        ) : showPanel ? (
          /* PAGE 3: SECURITY (S2-09 / S3-11 / S4-13 + proposed admin endpoints) */
          <div className="admin-layout">
            <div className="page-header">
              <div>
                <h1>Security</h1>
                <p className="page-lead">
                  What the assistant protected, who is using it, and whether every safety part
                  is working.
                </p>
              </div>
            </div>

            <div className="admin-shell">
              <AdminSidebar
                active={adminTab === 'request' ? requestBackTab || 'activity' : adminTab}
                onChange={openAdminTab}
                counts={adminCounts}
                onRefresh={refreshSecurityPanel}
                refreshing={eventsLoading || maskedTextsLoading}
              />

              <div className="admin-main">
                {eventsError && <ErrorExplanation code={eventsErrorCode} message={eventsError} />}

                {!eventsError && adminTab === 'overview' && (
                  <OverviewTab
                    events={events}
                    eventsLoading={eventsLoading}
                    aiCalls={aiCalls}
                    detector={detector}
                    sync={slackSync}
                    onOpen={openAdminTab}
                    onOpenRequest={openRequest}
                  />
                )}

                {!eventsError && adminTab === 'request' && (
                  <RequestDetail
                    requestId={selectedRequest}
                    events={events}
                    aiCalls={aiCalls}
                    maskedTexts={maskedTexts}
                    scores={detectorScores}
                    onBack={() => openAdminTab(requestBackTab)}
                  />
                )}

                {!eventsError && adminTab === 'activity' && (
                  <div className="tab-panel">
                    <header className="page-head">
                      <div>
                        <h2>Activity log</h2>
                        <p className="page-lead">
                          The full gateway log, step by step, newest first, with the exact codes. It
                          never contains message text, questions, answers or hidden values; only
                          kinds and counts.
                        </p>
                      </div>
                      <button
                        type="button"
                        className={`btn-ghost ${groupByRequest ? 'active' : ''}`}
                        onClick={() => setGroupByRequest((prev) => !prev)}
                      >
                        {groupByRequest ? 'Show All Steps' : 'Group by Request'}
                      </button>
                    </header>

                    {eventsLoading && events.length === 0 && (
                      <div className="meta-box empty-state">Loading security events…</div>
                    )}
                    {!eventsLoading && events.length === 0 && (
                      <div className="meta-box empty-state">No security events recorded yet.</div>
                    )}
                    {events.length > 0 && (
                      <SecurityEventsTable
                        events={events}
                        groupByRequest={groupByRequest}
                        expandedRequests={expandedRequests}
                        onToggleExpand={toggleRequestExpand}
                        onOpenRequest={openRequest}
                      />
                    )}
                  </div>
                )}

                {!eventsError && adminTab === 'masked' && (
                  <div className="tab-panel">
                    <header className="page-head">
                      <div>
                        <h2>Masked texts</h2>
                        <p className="page-lead">
                          Sanitized prompts sent to AI and messages removed as suspicious (newest first)
                        </p>
                      </div>
                    </header>
                    <p className="section-note">
                      <strong>Sent to AI</strong>: the masked text the AI received, exactly as it saw
                      it. <strong>Removed as suspicious</strong>: a message removed because it
                      contained hidden instructions; it was never sent to the AI. These texts hold
                      no real key or personal data and are deleted after 7 days.
                    </p>
                    {maskedTextsError && (
                      <ErrorExplanation code={maskedTextsErrorCode} message={maskedTextsError} />
                    )}
                    {!maskedTextsError && maskedTextsLoading && maskedTexts.length === 0 && (
                      <div className="meta-box empty-state">Loading masked texts…</div>
                    )}
                    {!maskedTextsError && (!maskedTextsLoading || maskedTexts.length > 0) && (
                      <MaskedTextsTable
                        items={maskedTexts}
                        expandedItems={expandedMaskedTexts}
                        onToggleExpand={toggleMaskedTextExpand}
                      />
                    )}
                  </div>
                )}

                {!eventsError && adminTab === 'flagged' &&
                  (flagged.status === 'error' ? (
                    <div className="tab-panel">
                      <ResourceState resource={flagged} what="blocked messages" />
                    </div>
                  ) : (
                    <FlaggedTab
                      items={flaggedItems}
                      fallback={flaggedFallback}
                      loading={flagged.status === 'loading' || flagged.status === 'idle'}
                      onOpenRequest={openRequest}
                    />
                  ))}

                {!eventsError && adminTab === 'ai' && (
                  <AiUsageTab resource={aiCalls} events={events} onOpenRequest={openRequest} />
                )}
                {!eventsError && adminTab === 'detector' && (
                  <DetectorTab detector={detector} maskedTexts={maskedTexts} onOpenRequest={openRequest} />
                )}
                {!eventsError && adminTab === 'channels' && <ChannelsTab resource={channelsInfo} />}
                {!eventsError && adminTab === 'people' && (
                  <PeopleTab accounts={accounts} sessions={sessions} />
                )}
                {!eventsError && adminTab === 'sync' && (
                  <SyncTab sync={slackSync} onSync={handleSlackSync} syncBusy={syncBusy} />
                )}
              </div>
            </div>
          </div>
        ) : (
          /* PAGE 2: CHAT */
          <div className="chat-layout">
            <section className="chat-hero">
              <h1>Ask about your team&apos;s Slack</h1>
              <p className="page-lead">
                Answers come only from channels you can see. Secrets and personal data are hidden
                before the AI reads anything.
              </p>
            </section>

            <div className="card chat-card">
              {!displayedQuestion && !typing && !errorInfo && !answerData && (
                <div className="chat-empty">
                  <span className="chat-empty-icon" aria-hidden="true">
                    <Icon name="chat" size={28} />
                  </span>
                  <p>
                    Try <span className="example">What happened in #dev this week?</span>
                  </p>
                </div>
              )}

              {displayedQuestion && (
                <div className="question-row">
                  <span className="question-bubble">
                    <MaskedText text={displayedQuestion} />
                  </span>
                </div>
              )}

              {/* "Typing…" waiting state: the seven checks run */}
              {typing && <SafetyJourneyWaiting />}

              {/* Error State (422, 500, 502, 503, 504 or Network Error) */}
              {errorInfo && !typing && (
                <ErrorExplanation code={errorInfo.code} message={errorInfo.message} />
              )}

              {/* Answer, Warning, Sources and Security Summary */}
              {answerData && !typing && <ChatAnswerView answerData={answerData} />}

              <form className="input-row" onSubmit={sendQuestion}>
                <div className="question-input-wrapper">
                  <div
                    className="question-highlight-layer"
                    data-testid="question-highlight"
                    aria-hidden="true"
                  >
                    {questionSegments.map((seg, idx) =>
                      seg.color ? (
                        <span
                          key={`${idx}-${seg.text}`}
                          className={`channel-token channel-token-${seg.color}`}
                          data-testid={`channel-token-${seg.color}`}
                          data-channel={seg.channel}
                          data-color={seg.color}
                        >
                          {seg.text}
                        </span>
                      ) : (
                        <span key={`${idx}-${seg.text}`}>{seg.text}</span>
                      ),
                    )}
                  </div>

                  <input
                    ref={questionInputRef}
                    type="text"
                    className={`text-input ${
                      questionSegments.some((s) => s.color) ? 'has-channel-tokens' : ''
                    }`}
                    placeholder="Type your question... (e.g. summarize #dev)"
                    value={question}
                    onChange={handleQuestionChange}
                    onKeyDown={handleQuestionKeyDown}
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="Your question"
                  />

                  {isPickerOpen && (
                    <ul
                      className="channel-picker-dropdown"
                      role="listbox"
                      aria-label="Channels"
                      data-testid="channel-picker"
                    >
                      {filteredChannels.map((ch, idx) => (
                        <li
                          key={ch}
                          role="option"
                          aria-selected={idx === safeHighlightedIndex}
                          className={`channel-picker-item ${
                            idx === safeHighlightedIndex ? 'active' : ''
                          }`}
                          data-testid={`channel-option-${ch}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectChannel(ch);
                          }}
                          onClick={() => handleSelectChannel(ch)}
                        >
                          {ch}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <button type="submit" className="btn-primary btn-send" disabled={typing}>
                  <Icon name="send" size={18} />
                  Send
                </button>
              </form>
              <p className="channel-picker-hint" data-testid="channel-picker-hint">
                {CHANNEL_PICKER_HINT}
              </p>
              {hasUnknownChannel && (
                <p className="channel-picker-hint text-danger">
                  A red channel name is not in your list. You can still send it, but the answer
                  will be &quot;no access&quot;; whether the channel exists is not revealed on
                  purpose.
                </p>
              )}
              <p className="server-line">
                Connected Server Address (Read from Settings): <code>{API_URL}</code>
              </p>
            </div>

            <HowItWorks />
          </div>
        )}
      </main>
    </div>
  );
}
