import { useEffect, useState } from 'react';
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
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import ErrorBox from '../components/ErrorBox';
import SideNav from '../components/SideNav';
import Spinner from '../components/Spinner';
import {
  FORBIDDEN_MASKED_TEXTS_MESSAGE,
  groupEventsByRequestId,
} from '../security';
import {
  extractStoppedRequests,
  flaggedFromMaskedTexts,
  groupFlagged,
  normalizeFlagged,
  sentFromMaskedTexts,
} from '../explain';
import { addNoticeText } from './security/Repositories';
import { RepoMapView } from './security/RepoMap';
import { useAdminResource } from '../useMotion';
import { MaskedTextsTable, SecurityEventsTable } from './security/EventTables';

export { MaskedTextsTable, SecurityEventsTable };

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
