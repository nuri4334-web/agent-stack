import { Fragment, useEffect, useState } from 'react';
import {
  activateAdminPerson,
  addAdminRepo,
  createAdminInvite,
  deactivateAdminPerson,
  getAdminActions,
  getAdminAiCalls,
  getAdminDetector,
  getAdminEvents,
  getAdminFlagged,
  getAdminMaskedTexts,
  getAdminPeople,
  getAdminRepoMap,
  getAdminRepos,
  getAdminRequestDetail,
  getAdminSessions,
  getAdminSources,
  getAdminSummary,
  rebuildAdminRepoMap,
  removeAdminRepo,
  saveAdminRepoMapLine,
  triggerAdminSync,
} from '../api';
import {
  ActionsTab,
  AiUsageTab,
  ChannelsTab,
  DetectorTab,
  FlaggedTab,
  OverviewTab,
  PeopleTab,
  ReposTab,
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
  groupFlagged,
  normalizeFlagged,
  sentFromMaskedTexts,
  stepLabel,
  unescapeSlackText,
} from '../explain';
import { addNoticeText } from './security/Repositories';
import { RepoMapView } from './security/RepoMap';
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
              typeof item.text === 'string' ? unescapeSlackText(item.text) : item.text,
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
  const [syncError, setSyncError] = useState(null);
  const [busyRepoId, setBusyRepoId] = useState(null);
  const [repoActionError, setRepoActionError] = useState(null);
  const [repoNotice, setRepoNotice] = useState(null);
  // The repo map of one repository (S6-03): replaces the repository list while open.
  const [openMapRepoId, setOpenMapRepoId] = useState(null);
  const [mapReloadKey, setMapReloadKey] = useState(0);
  const [editingPath, setEditingPath] = useState(null);
  const [savingPath, setSavingPath] = useState(null);
  const [mapSaveError, setMapSaveError] = useState(null);
  const [rebuildBusy, setRebuildBusy] = useState(false);
  const [mapNotice, setMapNotice] = useState(null);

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

  const resourceOptions = {
    enabled: isAdmin,
    reloadKey,
    onUnauthorized: onSessionLost,
  };
  const summary = useAdminResource(() => getAdminSummary(24), resourceOptions);
  const aiCalls = useAdminResource(() => getAdminAiCalls(100), resourceOptions);
  const sources = useAdminResource(getAdminSources, resourceOptions);
  const repos = useAdminResource(getAdminRepos, resourceOptions);
  const people = useAdminResource(getAdminPeople, resourceOptions);
  const sessions = useAdminResource(getAdminSessions, resourceOptions);
  const detector = useAdminResource(getAdminDetector, resourceOptions);
  const flagged = useAdminResource(() => getAdminFlagged('all', 100), resourceOptions);
  const adminActions = useAdminResource(() => getAdminActions(100), resourceOptions);

  const repoMap = useAdminResource(() => getAdminRepoMap(openMapRepoId), {
    enabled: isAdmin && activeTab === 'repositories' && openMapRepoId !== null,
    reloadKey: `${reloadKey}:${openMapRepoId}:${mapReloadKey}`,
    onUnauthorized: onSessionLost,
    resetOnKeyChange: false,
  });

  const requestDetail = useAdminResource(() => getAdminRequestDetail(requestId), {
    enabled: isAdmin && activeTab === 'request' && Boolean(requestId),
    reloadKey: `${reloadKey}:${requestId || ''}`,
    onUnauthorized: onSessionLost,
    resetOnKeyChange: true,
  });

  // Security (K9): non-admins see "Admins only." and zero sidebar/admin content.
  if (!isAdmin) {
    return (
      <div className="admin-layout">
        <ErrorBox code="FORBIDDEN" title="Admins only." message="Admins only.">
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

  const flaggedFallback = flagged.status === 'unavailable';
  const flaggedItems =
    flagged.status === 'ok'
      ? normalizeFlagged(flagged.data)
      : flaggedFallback
        ? flaggedFromMaskedTexts(maskedTexts)
        : [];
  const sentItems = sentFromMaskedTexts(maskedTexts);

  const refreshAll = () => {
    setSyncError(null);
    setReloadKey((n) => n + 1);
  };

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

  const handleSync = async () => {
    if (syncBusy) return;
    setSyncBusy(true);
    setSyncError(null);
    try {
      await triggerAdminSync();
      await new Promise((resolve) => setTimeout(resolve, 1500));
      setReloadKey((n) => n + 1);
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setSyncError({
        code: err?.code || 'SERVER_ERROR',
        message: err?.message || 'Could not start sync.',
      });
    } finally {
      setSyncBusy(false);
    }
  };

  // Add / Remove of a repository (S6-02): one at a time, then the list is loaded again.
  const handleRepoAction = async (action, repoId, isAdd = false) => {
    if (busyRepoId !== null) return;
    setBusyRepoId(repoId);
    setRepoActionError(null);
    setRepoNotice(null);
    try {
      const body = await action(repoId);
      setRepoNotice(isAdd ? addNoticeText(body?.started) : null);
      setReloadKey((n) => n + 1);
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setRepoActionError({
        code: err?.code || 'SERVER_ERROR',
        message: err?.message || 'Could not change this repository.',
      });
    } finally {
      setBusyRepoId(null);
    }
  };

  const closeRepoMap = () => {
    setOpenMapRepoId(null);
    setEditingPath(null);
    setMapSaveError(null);
    setMapNotice(null);
  };

  const handleSaveMapLine = async (path, text) => {
    if (savingPath !== null || openMapRepoId === null) return;
    setSavingPath(path);
    setMapSaveError(null);
    try {
      await saveAdminRepoMapLine(openMapRepoId, path, text);
      setEditingPath(null);
      setMapReloadKey((n) => n + 1);
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setMapSaveError({
        code: err?.code || 'SERVER_ERROR',
        message: err?.message || 'Could not save this line.',
      });
    } finally {
      setSavingPath(null);
    }
  };

  const handleRebuildMap = async () => {
    if (rebuildBusy || openMapRepoId === null) return;
    setRebuildBusy(true);
    setMapNotice(null);
    try {
      const body = await rebuildAdminRepoMap(openMapRepoId);
      setMapNotice(
        body?.started === true
          ? 'Rebuild started.'
          : 'A sync is running. Try Rebuild again in a minute.',
      );
      setMapReloadKey((n) => n + 1);
    } catch (err) {
      if (err?.status === 401) {
        onSessionLost?.();
        return;
      }
      setMapNotice(err?.message || 'Could not start the rebuild.');
    } finally {
      setRebuildBusy(false);
    }
  };

  const stoppedCount = extractStoppedRequests(events, maskedTexts).length;

  const visibleJiraProjects =
    sources.status === 'ok'
      ? (sources.data?.jira?.projects || []).filter((p) => p && p.status !== 'blocked')
      : [];
  const visibleSourcesCount =
    sources.status === 'ok'
      ? (sources.data?.slack?.channels || []).filter((c) => c?.status !== 'blocked').length +
        (sources.data?.jira?.configured !== false || visibleJiraProjects.length > 0
          ? visibleJiraProjects.length
          : 0)
      : undefined;

  const groupedFlaggedCount = groupFlagged(flaggedItems).length;

  const adminCounts = {
    stopped: stoppedCount || undefined,
    activity: events.length ? groupEventsByRequestId(events).length : undefined,
    actions:
      adminActions.status === 'ok' && adminActions.data.length > 0
        ? adminActions.data.length
        : undefined,
    ai:
      aiCalls.status === 'ok'
        ? (aiCalls.data?.totals?.calls ?? aiCalls.data?.calls?.length ?? undefined)
        : undefined,
    flagged: groupedFlaggedCount + sentItems.length || undefined,
    detector:
      detector.status === 'ok'
        ? detector.data?.status === 'ready'
          ? 'Ready'
          : 'Down'
        : undefined,
    channels: visibleSourcesCount || undefined,
    people: people.status === 'ok' ? people.data.length : undefined,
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
          refreshing={eventsLoading || maskedTextsLoading || summary.status === 'refreshing'}
        />

        <div className="admin-main">
          {activeTab === 'overview' && (
            <OverviewTab
              summary={summary}
              events={events}
              eventsLoading={eventsLoading}
              eventsError={eventsError}
              eventsErrorCode={eventsErrorCode}
              aiCalls={aiCalls}
              detector={detector}
              sources={sources}
              onOpen={handleSelectTab}
              onOpenRequest={handleOpenRequest}
            />
          )}

          {activeTab === 'stopped' &&
            (eventsError ? (
              <ErrorBox code={eventsErrorCode} message={eventsError} />
            ) : (
              <StoppedRequestsTab
                events={events}
                maskedTexts={maskedTexts}
                loading={eventsLoading}
                onOpenRequest={handleOpenRequest}
              />
            ))}

          {activeTab === 'request' && (
            <RequestDetail
              requestId={requestId}
              requestResource={requestDetail}
              aiCalls={aiCalls}
              onBack={() => handleSelectTab(backSection || 'activity')}
            />
          )}

          {activeTab === 'activity' && (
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

              {eventsError && <ErrorBox code={eventsErrorCode} message={eventsError} />}
              {!eventsError && eventsLoading && events.length === 0 && (
                <div className="meta-box empty-state">
                  <Spinner label="Loading security events…" />
                </div>
              )}
              {!eventsError && !eventsLoading && events.length === 0 && (
                <EmptyState icon="clock" text="No security events recorded yet." />
              )}
              {!eventsError && events.length > 0 && (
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

          {(activeTab === 'flagged' || activeTab === 'masked') &&
            (flagged.status === 'error' ? (
              <div className="tab-panel">
                <ResourceState resource={flagged} what="flagged messages" />
              </div>
            ) : (
              <FlaggedTab
                key={activeTab}
                items={flaggedItems}
                sentItems={sentItems}
                fallback={flaggedFallback}
                loading={flagged.status === 'loading' || flagged.status === 'idle'}
                onOpenRequest={handleOpenRequest}
                initialFilter={activeTab === 'masked' ? 'sent' : 'all'}
              />
            ))}

          {activeTab === 'ai' && (
            <AiUsageTab resource={aiCalls} events={events} onOpenRequest={handleOpenRequest} />
          )}

          {activeTab === 'actions' && <ActionsTab actions={adminActions} />}

          {activeTab === 'detector' && (
            <DetectorTab
              detector={detector}
              maskedTexts={maskedTexts}
              onOpenRequest={handleOpenRequest}
            />
          )}

          {activeTab === 'channels' && <ChannelsTab sources={sources} />}

          {activeTab === 'repositories' && openMapRepoId !== null && (
            <RepoMapView
              repo={
                (repos.data?.repos || []).find((r) => r.repo_id === openMapRepoId) || {
                  repo_id: openMapRepoId,
                  full_name: 'Repository',
                }
              }
              map={repoMap}
              onBack={closeRepoMap}
              onRebuild={handleRebuildMap}
              onEdit={(path) => {
                setEditingPath(path);
                setMapSaveError(null);
              }}
              onCancelEdit={() => {
                setEditingPath(null);
                setMapSaveError(null);
              }}
              onSave={handleSaveMapLine}
              onRetry={() => setMapReloadKey((n) => n + 1)}
              editingPath={editingPath}
              savingPath={savingPath}
              rebuildBusy={rebuildBusy}
              saveError={mapSaveError}
              notice={mapNotice}
            />
          )}

          {activeTab === 'repositories' && openMapRepoId === null && (
            <ReposTab
              repos={repos}
              onAdd={(repoId) => handleRepoAction(addAdminRepo, repoId, true)}
              onRemove={(repoId) => handleRepoAction(removeAdminRepo, repoId)}
              onOpenMap={(repoId) => {
                setMapNotice(null);
                setOpenMapRepoId(repoId);
              }}
              onRetry={() => setReloadKey((n) => n + 1)}
              busyRepoId={busyRepoId}
              actionError={repoActionError}
              notice={repoNotice}
            />
          )}

          {activeTab === 'people' && (
            <PeopleTab
              people={people}
              sessions={sessions}
              currentUser={currentUser}
              reloadKey={reloadKey}
              onCreateInvite={createAdminInvite}
              onDeactivate={deactivateAdminPerson}
              onActivate={activateAdminPerson}
              onRefresh={refreshAll}
              onSessionLost={onSessionLost}
            />
          )}

          {activeTab === 'sync' && (
            <SyncTab
              sources={sources}
              onSync={handleSync}
              syncBusy={syncBusy}
              syncError={syncError}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default Security;
