import { Fragment, useEffect, useState } from 'react';
import {
  getAdminAccounts,
  getAdminAiCalls,
  getAdminChannels,
  getAdminDetector,
  getAdminDetectorScores,
  getAdminEvents,
  getAdminFlagged,
  getAdminMaskedTexts,
  getAdminSessions,
  getAdminSlackSync,
  startAdminSlackSync,
} from '../api';
import {
  AiUsageTab,
  ChannelsTab,
  DetectorTab,
  FlaggedTab,
  OverviewTab,
  PeopleTab,
  RequestDetail,
  ResourceState,
  StoppedRequestsTab,
  SyncTab,
} from '../AdminViews';
import Badge from '../components/Badge';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import ErrorBox from '../components/ErrorBox';
import SideNav from '../components/SideNav';
import Spinner from '../components/Spinner';
import { ReasonNote, RequestExplanation } from '../SecurityExplain';
import { formatDuration, formatLocalTime } from '../format';
import {
  EMPTY_MASKED_TEXTS_MESSAGE,
  FORBIDDEN_MASKED_TEXTS_MESSAGE,
  MASKED_TEXT_PREVIEW_LENGTH,
  formatMaskedKinds,
  formatMaskedTextKind,
  getEventKey,
  getMaskedTextKey,
  groupEventsByRequestId,
  isSuspiciousMaskedTextKind,
  truncateMaskedText,
} from '../security';
import {
  extractStoppedRequests,
  flaggedFromMaskedTexts,
  formatKindCounts,
  normalizeFlagged,
  stepLabel,
} from '../explain';
import { useAdminResource } from '../useMotion';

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
      {alarm === true && <Badge tone="alarm">ALARM</Badge>}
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
      <span className="cell-note">{formatKindCounts(maskedKinds)}</span>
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

export function SecurityEventsTable({
  events = [],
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
                            <Button
                              variant="link"
                              className="row-open-request"
                              onClick={() => onOpenRequest(group.request_id)}
                            >
                              Open the full request page →
                            </Button>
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
    <Badge
      tone={isSuspicious ? 'warn' : 'neutral'}
      className={
        isSuspicious
          ? 'masked-kind-badge masked-kind-suspicious'
          : 'masked-kind-badge masked-kind-sent'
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
    </Badge>
  );
}

export function MaskedTextsTable({ items = [], expandedItems = {}, onToggleExpand }) {
  if (!Array.isArray(items) || items.length === 0) {
    return <EmptyState icon="eyeOff" text={EMPTY_MASKED_TEXTS_MESSAGE} />;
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
                  isSuspicious ? 'masked-text-row suspicious-row row-warning' : 'masked-text-row'
                }
                data-suspicious={isSuspicious ? 'true' : 'false'}
                data-kind={item.kind || ''}
                onClick={canToggle && onToggleExpand ? () => onToggleExpand(itemKey) : undefined}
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
                      Suspicion score {item.score.toFixed(2)} (the detector removes messages from
                      0.50)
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

/** Security panel page: sidebar navigation and all admin monitoring & access views. */
export function Security({
  currentUser = null,
  section = 'overview',
  requestId = null,
  onSelectSection,
  onOpenRequest,
  onBackToChat,
  onSessionLost,
}) {
  const [backSection, setBackSection] = useState('overview');
  const [reloadKey, setReloadKey] = useState(0);
  const [syncBusy, setSyncBusy] = useState(false);

  const [eventsState, setEventsState] = useState({
    key: null,
    items: [],
    error: '',
    errorCode: '',
  });
  const [groupByRequest, setGroupByRequest] = useState(true);
  const [expandedRequests, setExpandedRequests] = useState({});

  const [maskedState, setMaskedState] = useState({
    key: null,
    items: [],
    error: '',
    errorCode: '',
  });
  const [expandedMaskedTexts, setExpandedMaskedTexts] = useState({});

  const isAdmin = currentUser?.role === 'admin';
  const activeTab = requestId ? 'request' : section || 'overview';

  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    getAdminEvents(50).then(
      (list) => {
        if (!cancelled) {
          setEventsState({ key: reloadKey, items: list, error: '', errorCode: '' });
        }
      },
      (err) => {
        if (cancelled) return;
        if (err?.status === 401) {
          onSessionLost?.();
          return;
        }
        if (err?.status === 403) {
          setEventsState({
            key: reloadKey,
            items: [],
            error: 'Admins only.',
            errorCode: 'FORBIDDEN',
          });
          return;
        }
        setEventsState({
          key: reloadKey,
          items: [],
          error: err?.message || 'Could not load security events.',
          errorCode: err?.code || 'SERVER_ERROR',
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isAdmin, reloadKey, onSessionLost]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let cancelled = false;
    getAdminMaskedTexts(50).then(
      (list) => {
        if (!cancelled) {
          setMaskedState({ key: reloadKey, items: list, error: '', errorCode: '' });
        }
      },
      (err) => {
        if (cancelled) return;
        if (err?.status === 401) {
          onSessionLost?.();
          return;
        }
        if (err?.status === 403) {
          setMaskedState({
            key: reloadKey,
            items: [],
            error: err?.message || FORBIDDEN_MASKED_TEXTS_MESSAGE,
            errorCode: 'FORBIDDEN',
          });
          return;
        }
        setMaskedState({
          key: reloadKey,
          items: [],
          error: err?.message || 'Could not load masked texts.',
          errorCode: err?.code || 'SERVER_ERROR',
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isAdmin, reloadKey, onSessionLost]);

  const events = isAdmin ? eventsState.items : [];
  const eventsLoading = isAdmin && eventsState.key !== reloadKey;
  const eventsError = isAdmin ? eventsState.error : '';
  const eventsErrorCode = isAdmin ? eventsState.errorCode : '';

  const maskedTexts = isAdmin ? maskedState.items : [];
  const maskedTextsLoading = isAdmin && maskedState.key !== reloadKey;
  const maskedTextsError = isAdmin ? maskedState.error : '';
  const maskedTextsErrorCode = isAdmin ? maskedState.errorCode : '';

  const resourceOptions = {
    enabled: isAdmin,
    reloadKey,
    onUnauthorized: onSessionLost,
  };
  const aiCalls = useAdminResource(() => getAdminAiCalls(50), resourceOptions);
  const channelsInfo = useAdminResource(getAdminChannels, resourceOptions);
  const accounts = useAdminResource(getAdminAccounts, resourceOptions);
  const sessions = useAdminResource(getAdminSessions, resourceOptions);
  const slackSync = useAdminResource(getAdminSlackSync, resourceOptions);
  const detector = useAdminResource(getAdminDetector, resourceOptions);
  const flagged = useAdminResource(() => getAdminFlagged('all', 100), resourceOptions);

  const flaggedFallback = flagged.status === 'unavailable';
  const flaggedItems =
    flagged.status === 'ok'
      ? normalizeFlagged(flagged.data)
      : flaggedFallback
        ? flaggedFromMaskedTexts(maskedTexts)
        : [];

  const detectorScores = useAdminResource(() => getAdminDetectorScores(requestId), {
    enabled: isAdmin && activeTab === 'request' && Boolean(requestId),
    reloadKey: `${reloadKey}:${requestId}`,
    onUnauthorized: onSessionLost,
  });

  if (currentUser && !isAdmin) {
    return (
      <div className="admin-layout">
        <ErrorBox code="FORBIDDEN" message="You don't have permission for this page.">
          {onBackToChat && (
            <div className="error-box-actions">
              <Button variant="secondary" size="sm" onClick={onBackToChat}>
                Back to Chat
              </Button>
            </div>
          )}
        </ErrorBox>
      </div>
    );
  }

  const refreshAll = () => setReloadKey((n) => n + 1);

  const handleSelectTab = (tab) => {
    setBackSection(tab);
    onSelectSection?.(tab);
    if (typeof window !== 'undefined') window.scrollTo(0, 0);
  };

  const handleOpenRequest = (id) => {
    if (!id) return;
    if (activeTab !== 'request') setBackSection(activeTab);
    onOpenRequest?.(id);
    if (typeof window !== 'undefined') window.scrollTo(0, 0);
  };

  const handleSlackSync = async () => {
    if (syncBusy) return;
    setSyncBusy(true);
    try {
      await startAdminSlackSync();
      await new Promise((resolve) => setTimeout(resolve, 2600));
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
    } finally {
      setSyncBusy(false);
      setReloadKey((n) => n + 1);
    }
  };

  const stoppedCount = extractStoppedRequests(events, maskedTexts).length;

  const adminCounts = {
    stopped: stoppedCount || undefined,
    activity: events.length ? groupEventsByRequestId(events).length : undefined,
    ai: aiCalls.status === 'ok' ? aiCalls.data.length : undefined,
    flagged: flaggedItems.length || undefined,
    masked: maskedTexts.length || undefined,
    detector:
      detector.status === 'ok'
        ? detector.data?.status === 'ready'
          ? 'Ready'
          : 'Down'
        : undefined,
    channels: channelsInfo.status === 'ok' ? channelsInfo.data.length : undefined,
    people: accounts.status === 'ok' ? accounts.data.length : undefined,
  };

  return (
    <div className="admin-layout">
      <div className="page-header">
        <div>
          <h1>Security</h1>
          <p className="page-lead">
            What the assistant protected, who is using it, and whether every safety part is working.
          </p>
        </div>
      </div>

      <div className="admin-shell">
        <SideNav
          active={activeTab === 'request' ? backSection || 'activity' : activeTab}
          onChange={handleSelectTab}
          counts={adminCounts}
          onRefresh={refreshAll}
          refreshing={eventsLoading || maskedTextsLoading}
        />

        <div className="admin-main">
          {eventsError && <ErrorBox code={eventsErrorCode} message={eventsError} />}

          {!eventsError && activeTab === 'overview' && (
            <OverviewTab
              events={events}
              eventsLoading={eventsLoading}
              aiCalls={aiCalls}
              detector={detector}
              sync={slackSync}
              onOpen={handleSelectTab}
              onOpenRequest={handleOpenRequest}
            />
          )}

          {!eventsError && activeTab === 'stopped' && (
            <StoppedRequestsTab
              events={events}
              maskedTexts={maskedTexts}
              loading={eventsLoading}
              onOpenRequest={handleOpenRequest}
            />
          )}

          {!eventsError && activeTab === 'request' && (
            <RequestDetail
              requestId={requestId}
              events={events}
              aiCalls={aiCalls}
              maskedTexts={maskedTexts}
              scores={detectorScores}
              onBack={() => handleSelectTab(backSection || 'activity')}
            />
          )}

          {!eventsError && activeTab === 'activity' && (
            <div className="tab-panel">
              <header className="page-head">
                <div>
                  <h2>Activity log</h2>
                  <p className="page-lead">
                    The full gateway log, step by step, newest first, with the exact codes. It
                    never contains message text, questions, answers or hidden values; only kinds and
                    counts.
                  </p>
                </div>
                <Button
                  variant="ghost"
                  active={groupByRequest}
                  onClick={() => setGroupByRequest((prev) => !prev)}
                >
                  {groupByRequest ? 'Show All Steps' : 'Group by Request'}
                </Button>
              </header>

              {eventsLoading && events.length === 0 && (
                <div className="meta-box empty-state">
                  <Spinner label="Loading security events…" />
                </div>
              )}
              {!eventsLoading && events.length === 0 && (
                <EmptyState icon="clock" text="No security events recorded yet." />
              )}
              {events.length > 0 && (
                <SecurityEventsTable
                  events={events}
                  groupByRequest={groupByRequest}
                  expandedRequests={expandedRequests}
                  onToggleExpand={(key) =>
                    setExpandedRequests((prev) => ({ ...prev, [key]: !prev[key] }))
                  }
                  onOpenRequest={handleOpenRequest}
                />
              )}
            </div>
          )}

          {!eventsError && activeTab === 'masked' && (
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
                <strong>Sent to AI</strong>: the masked text the AI received, exactly as it saw it.{' '}
                <strong>Removed as suspicious</strong>: a message removed because it contained
                hidden instructions; it was never sent to the AI. These texts hold no real key or
                personal data and are deleted after 7 days.
              </p>
              {maskedTextsError && (
                <ErrorBox code={maskedTextsErrorCode} message={maskedTextsError} />
              )}
              {!maskedTextsError && maskedTextsLoading && maskedTexts.length === 0 && (
                <div className="meta-box empty-state">
                  <Spinner label="Loading masked texts…" />
                </div>
              )}
              {!maskedTextsError && (!maskedTextsLoading || maskedTexts.length > 0) && (
                <MaskedTextsTable
                  items={maskedTexts}
                  expandedItems={expandedMaskedTexts}
                  onToggleExpand={(key) =>
                    setExpandedMaskedTexts((prev) => ({ ...prev, [key]: !prev[key] }))
                  }
                />
              )}
            </div>
          )}

          {!eventsError &&
            activeTab === 'flagged' &&
            (flagged.status === 'error' ? (
              <div className="tab-panel">
                <ResourceState resource={flagged} what="blocked messages" />
              </div>
            ) : (
              <FlaggedTab
                items={flaggedItems}
                fallback={flaggedFallback}
                loading={flagged.status === 'loading' || flagged.status === 'idle'}
                onOpenRequest={handleOpenRequest}
              />
            ))}

          {!eventsError && activeTab === 'ai' && (
            <AiUsageTab resource={aiCalls} events={events} onOpenRequest={handleOpenRequest} />
          )}
          {!eventsError && activeTab === 'detector' && (
            <DetectorTab
              detector={detector}
              maskedTexts={maskedTexts}
              onOpenRequest={handleOpenRequest}
            />
          )}
          {!eventsError && activeTab === 'channels' && <ChannelsTab resource={channelsInfo} />}
          {!eventsError && activeTab === 'people' && (
            <PeopleTab accounts={accounts} sessions={sessions} />
          )}
          {!eventsError && activeTab === 'sync' && (
            <SyncTab sync={slackSync} onSync={handleSlackSync} syncBusy={syncBusy} />
          )}
        </div>
      </div>
    </div>
  );
}

export default Security;
