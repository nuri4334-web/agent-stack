import { useCallback, useEffect, useRef, useState } from 'react';
import { approveAction, askQuestion, getJiraItems, getJiraProjects, getPeopleHandles, refreshBrowse } from '../api';
import ActionCard from '../components/ActionCard';
import BrowseText from '../components/BrowseText';
import Card from '../components/Card';
import JiraItemActions from '../components/JiraItemActions';
import Mascot from '../components/Mascot';
import PageShell from '../components/PageShell';
import TabSearch from '../components/TabSearch';
import { BROWSE_TEXTS, jiraTaskCommand } from '../browse';
import { formatLocalTime } from '../format';
import Icon from '../Icon';
import { countViews, filterItems, statusTone } from '../jiraView';
import { JIRA_TEXTS } from '../redesignTexts';
import { useQuietReload } from '../useQuietReload';
import { InitialAvatar, ProviderIcon, SideMenuGroup, StatCard, StatusPill } from '../ui';

function SuspiciousBadge() {
  return (
    <span className="browse-badge" data-testid="suspicious-badge">
      {BROWSE_TEXTS.suspicious}
    </span>
  );
}

/** One task opened: its text and comments (plain text; a link only where the detector found the text clean). */
export function JiraItemDetail({ item }) {
  if (!item) return null;
  const comments = Array.isArray(item.comments) ? item.comments : [];
  return (
    <div className="browse-detail" data-testid={`jira-item-detail-${item.key}`}>
      <div className="browse-body">
        <BrowseText text={item.text} allowLinks={item.suspicious === false} />
      </div>
      {comments.length > 0 && (
        <ul className="browse-list browse-comments">
          {comments.map((comment, index) => (
            <li key={`${comment.sent_at}-${index}`} className="browse-message" data-testid={`jira-comment-${index}`}>
              <div className="browse-meta">
                <span className="browse-author">{comment.author}</span>
                <span className="browse-time">{formatLocalTime(comment.sent_at)}</span>
                {comment.suspicious === true && <SuspiciousBadge />}
              </div>
              <div className="browse-body">
                <BrowseText text={comment.text} allowLinks={comment.suspicious === false} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Tasks of a project, newest first; a click on a row opens it (`renderActions(item)` goes under the opened one). */
export function JiraItemList({ items = [], openKey = null, onOpen, renderActions }) {
  return (
    <ul className="browse-list browse-items jira-rows">
      <li className="jira-row-head" aria-hidden="true">
        <span>{JIRA_TEXTS.colTask}</span>
        <span>{JIRA_TEXTS.colStatus}</span>
        <span>{JIRA_TEXTS.colAssignee}</span>
      </li>
      {items.map((item) => (
        <li key={item.key} className="browse-item jira-row-item">
          <button
            type="button"
            className="jira-row"
            data-testid={`jira-item-${item.key}`}
            aria-expanded={openKey === item.key}
            onClick={() => onOpen?.(item.key)}
          >
            <span className="jira-row-task">
              <span className="browse-item-key">{item.key}</span>
              <span className="browse-item-title">{item.title}</span>
              {item.suspicious === true && <SuspiciousBadge />}
            </span>
            <span className="jira-row-status">
              <StatusPill tone={statusTone(item.status)}>{item.status || BROWSE_TEXTS.noStatus}</StatusPill>
            </span>
            <span className="jira-row-assignee">
              {item.assignee ? <InitialAvatar name={item.assignee} size="sm" /> : null}
              <span className={item.assignee ? 'browse-item-assignee-name' : 'browse-item-assignee'}>
                {item.assignee || BROWSE_TEXTS.unassigned}
              </span>
            </span>
          </button>
          {openKey === item.key && <JiraItemDetail item={item} />}
          {openKey === item.key && renderActions ? renderActions(item) : null}
        </li>
      ))}
    </ul>
  );
}

function isApproved(result) {
  return result?.status === 'done' || result?.action?.status === 'done';
}

function JiraTabInner({ target: targetProp, jump, onJumpDone, onSelectTarget, onPickResult, onSessionLost, currentUser, onAskQuestion }) {
  const [projects, setProjects] = useState(null);
  const [projectsError, setProjectsError] = useState(false);
  const [autoKey, setAutoKey] = useState(null); // the only project, chosen for the person when the address names none
  const target = targetProp || autoKey;
  const [viewFilter, setViewFilter] = useState('all');
  const [view, setView] = useState({ phase: targetProp ? 'loading' : 'idle', items: [], nextBefore: null });
  const [openKey, setOpenKey] = useState(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [people, setPeople] = useState([]);
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState('');
  const [sending, setSending] = useState(false);
  const [proposed, setProposed] = useState(null);
  const [note, setNote] = useState('');
  const requestRef = useRef(0);
  const [jumpSeen, setJumpSeen] = useState(0); // the search result already opened
  const olderRef = useRef(null);

  const lostSession = useCallback(
    (err) => {
      if (err?.status === 401) {
        onSessionLost?.();
        return true;
      }
      return false;
    },
    [onSessionLost],
  );

  const [listTick, setListTick] = useState(0);
  const [pageTick, setPageTick] = useState(0);

  // S7-03: after an approved change the project is read again until it shows.
  const [reloadQuietly, stopReload] = useQuietReload({
    view,
    setView,
    field: 'items',
    load: () => getJiraItems(target),
    keyOf: (item) => item.key,
    timeOf: (item) => item.sent_at,
    onError: (err) => {
      if (err?.status === 404) setView({ phase: 'notFound', items: [], nextBefore: null });
      return err?.status === 404 || lostSession(err);
    },
  });
  const reloadAfterWrite = () => {
    if (view.phase === 'ready') reloadQuietly();
    else reload();
  };

  useEffect(() => {
    let cancelled = false;
    getJiraProjects().then(
      (list) => {
        if (cancelled) return;
        setProjects(list);
        if (!targetProp && Array.isArray(list) && list.length === 1 && list[0]?.key) {
          setView({ phase: 'loading', items: [], nextBefore: null });
          setAutoKey(list[0].key);
        }
      },
      (err) => {
        if (!cancelled && !lostSession(err)) setProjectsError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [listTick, lostSession, targetProp]);

  const retryList = () => {
    setProjectsError(false);
    setListTick((tick) => tick + 1);
  };

  useEffect(() => {
    if (!target) return undefined;
    let cancelled = false;
    getJiraItems(target).then(
      (page) => {
        if (cancelled) return;
        requestRef.current += 1;
        setView({ phase: 'ready', items: page.items, nextBefore: page.next_before });
      },
      (err) => {
        if (cancelled || lostSession(err)) return;
        requestRef.current += 1;
        setView({ phase: err?.status === 404 ? 'notFound' : 'error', items: [], nextBefore: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target, pageTick, lostSession]);

  // A reload by the person (retry): show "Loading…" first.
  const reload = () => {
    stopReload();
    setView({ phase: 'loading', items: [], nextBefore: null });
    setPageTick((tick) => tick + 1);
  };

  const loadOlder = async () => {
    if (!target || !view.nextBefore || loadingOlder) return;
    const id = requestRef.current;
    setLoadingOlder(true);
    try {
      const page = await getJiraItems(target, { before: view.nextBefore });
      if (requestRef.current !== id) return;
      setView((current) => ({
        phase: 'ready',
        items: [...current.items, ...page.items],
        nextBefore: page.next_before,
      }));
    } catch (err) {
      if (!lostSession(err)) setView((current) => ({ ...current, phase: 'error' }));
    } finally {
      setLoadingOlder(false);
    }
  };

  // A search result opens its task: the older pages are read until the task is in the list (the 30-day window).
  const jumpKey = jump && jump.project === target ? jump.key : null;
  const jumpN = jump ? jump.n : 0;
  const found = jumpKey !== null && view.phase === 'ready' && view.items.some((item) => item.key === jumpKey);
  if (found && jumpSeen !== jumpN) {
    setJumpSeen(jumpN);
    setOpenKey(jumpKey);
    setViewFilter('all'); // the task must be visible
  }
  const exhausted = jumpKey !== null && view.phase === 'ready' && !found && !view.nextBefore;
  useEffect(() => {
    olderRef.current = loadOlder;
  });
  const waitingForOlder = jumpKey !== null && view.phase === 'ready' && !found && Boolean(view.nextBefore) && !loadingOlder;
  useEffect(() => {
    if (found || exhausted) onJumpDone?.(jumpN);
    else if (waitingForOlder) olderRef.current();
  }, [found, exhausted, waitingForOlder, jumpN, onJumpDone]);

  const openForm = async () => {
    setFormOpen(true);
    try {
      const handles = await getPeopleHandles();
      setPeople(handles);
      setAssignee((current) => current || handles[0]?.username || '');
    } catch (err) {
      lostSession(err);
    }
  };

  const command = jiraTaskCommand(target, assignee, title);

  const submit = async () => {
    if (!command || sending) return;
    setSending(true);
    setNote('');
    setProposed(null);
    try {
      const response = await askQuestion(command);
      if (response?.status === 'action_proposed' && response.action && typeof response.action === 'object') {
        setProposed(response.action);
        setTitle('');
        setFormOpen(false);
      } else {
        setNote(typeof response?.answer === 'string' ? response.answer : '');
      }
    } catch (err) {
      if (!lostSession(err)) setNote(err?.message || BROWSE_TEXTS.loadError);
    } finally {
      setSending(false);
    }
  };

  const approve = async (action) => {
    const result = await approveAction(action.id);
    if (isApproved(result)) {
      try {
        await refreshBrowse('jira', target);
      } catch {
        // A limit (429) or an error is ignored: the list is reloaded anyway.
      }
      reloadAfterWrite();
    }
    return result;
  };

  const projectList = Array.isArray(projects) ? projects : [];
  const project = projectList.find((entry) => entry.key === target) || null;
  const counts = countViews(view.items, currentUser);
  const shownItems = filterItems(view.items, viewFilter, currentUser);
  const viewItems = [
    { id: 'all', label: JIRA_TEXTS.viewAll, icon: 'list' },
    { id: 'mine', label: JIRA_TEXTS.viewMine, icon: 'user' },
    { id: 'unassigned', label: JIRA_TEXTS.viewUnassigned, icon: 'users' },
  ].map((entry) => ({
    ...entry,
    count: counts[entry.id],
    active: viewFilter === entry.id,
    onSelect: () => setViewFilter(entry.id),
    attrs: { 'data-testid': `jira-view-${entry.id}`, title: `${counts[entry.id]} loaded` },
  }));

  const sidebar = (
    <>
      <h2 className="side-heading shell-title">
        <ProviderIcon provider="jira" size={26} />
        Jira
      </h2>
      <SideMenuGroup
        title={JIRA_TEXTS.projectsTitle}
        ariaLabel={JIRA_TEXTS.projectsLabel}
        className="browse-targets"
        items={projectList.map((entry) => ({
          id: entry.key,
          label: entry.name || entry.key,
          leading: <ProviderIcon provider="jira" size={18} />,
          count: entry.name ? entry.key : undefined,
          active: entry.key === target,
          onSelect: () => onSelectTarget?.(entry.key),
          attrs: { 'data-testid': `jira-project-${entry.key}` },
        }))}
      />
      <select
        className="browse-select"
        aria-label="Project"
        data-testid="jira-project-select"
        value={target || ''}
        onChange={(event) => event.target.value && onSelectTarget?.(event.target.value)}
      >
        <option value="">{BROWSE_TEXTS.chooseProject}</option>
        {projectList.map((entry) => (
          <option key={entry.key} value={entry.key}>
            {entry.key}
            {entry.name ? ` ${entry.name}` : ''}
          </option>
        ))}
      </select>
      {projects !== null && projectList.length === 0 && <p className="browse-note">{BROWSE_TEXTS.noProjects}</p>}
      {projectsError && (
        <p className="browse-note" role="alert">
          {BROWSE_TEXTS.loadError}{' '}
          <button type="button" className="link-button" onClick={retryList}>
            {BROWSE_TEXTS.retry}
          </button>
        </p>
      )}
      {target && view.phase === 'ready' && (
        <SideMenuGroup title={JIRA_TEXTS.viewsTitle} items={viewItems} className="side-views" />
      )}
      {target && view.phase === 'ready' && <p className="aside-card-note">{JIRA_TEXTS.viewsNote}</p>}
      {target && (
        <div className="side-foot">
          <Mascot pose="wave" size={96} />
          <button type="button" className="btn-ghost btn-sm" data-testid="jira-ask-project" onClick={() => onAskQuestion?.(`@${target} `)}>
            <Icon name="chat" size={16} />
            {JIRA_TEXTS.askButton}
          </button>
        </div>
      )}
    </>
  );

  return (
    <div data-testid="jira-tab">
      <PageShell sidebar={sidebar} sidebarLabel={JIRA_TEXTS.projectsLabel} className="browse-shell">
        {!target ? (
          <Card className="browse-main">
            <TabSearch tab="jira" onPick={onPickResult} onSessionLost={onSessionLost} />
            <div className="browse-empty">
              <Mascot pose="wave" size={120} />
              <h2 className="browse-title">{JIRA_TEXTS.pickTitle}</h2>
              <p className="browse-note">{BROWSE_TEXTS.chooseProject}</p>
            </div>
          </Card>
        ) : (
          <>
            <div className="browse-head jira-head">
              <h2 className="browse-title">
                {project?.name || target}
                <StatusPill tone="neutral">{target}</StatusPill>
              </h2>
              {view.phase !== 'notFound' && (
                <button type="button" className="btn-primary" data-testid="jira-new-task" onClick={openForm}>
                  <Icon name="plus" size={18} />
                  {BROWSE_TEXTS.newTask}
                </button>
              )}
            </div>
            {view.phase === 'ready' && (
              <div className="stat-row" data-testid="jira-stats">
                <StatCard icon="layers" tone="violet" label={JIRA_TEXTS.statTotal} value={counts.all} hint={JIRA_TEXTS.statHint} />
                <StatCard icon="user" tone="lime" label={JIRA_TEXTS.statMine} value={counts.mine} hint={JIRA_TEXTS.statHint} />
                <StatCard icon="users" tone="warn" label={JIRA_TEXTS.statUnassigned} value={counts.unassigned} hint={JIRA_TEXTS.statHint} />
              </div>
            )}
            <Card className="browse-main jira-main">
              <TabSearch tab="jira" onPick={onPickResult} onSessionLost={onSessionLost} />
              {formOpen && (
                <div className="browse-compose browse-task-form">
                  <input
                    type="text"
                    className="browse-input"
                    data-testid="jira-task-title"
                    placeholder={BROWSE_TEXTS.taskTitlePlaceholder}
                    aria-label={BROWSE_TEXTS.taskTitlePlaceholder}
                    value={title}
                    maxLength={500}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                  <select
                    className="browse-select-inline"
                    aria-label="Assignee"
                    data-testid="jira-task-assignee"
                    value={assignee}
                    onChange={(event) => setAssignee(event.target.value)}
                  >
                    {people.map((person) => (
                      <option key={person.username} value={person.username}>
                        +{person.username}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-primary"
                    data-testid="jira-task-submit"
                    disabled={!command || sending}
                    onClick={submit}
                  >
                    {BROWSE_TEXTS.send}
                  </button>
                </div>
              )}
              {note && (
                <p className="browse-note" data-testid="jira-compose-note">
                  {note}
                </p>
              )}
              {proposed && (
                <div data-testid="jira-action">
                  <ActionCard action={proposed} variant="chat" onApprove={approve} onSessionLost={onSessionLost} />
                </div>
              )}

              {view.phase === 'loading' && <p className="browse-note">{BROWSE_TEXTS.loading}</p>}
              {view.phase === 'notFound' && <p className="browse-note">{BROWSE_TEXTS.notFound}</p>}
              {view.phase === 'error' && (
                <p className="browse-note" role="alert">
                  {BROWSE_TEXTS.loadError}{' '}
                  <button type="button" className="link-button" data-testid="jira-retry" onClick={() => reload()}>
                    {BROWSE_TEXTS.retry}
                  </button>
                </p>
              )}
              {view.phase === 'ready' && view.items.length === 0 && <p className="browse-note">{BROWSE_TEXTS.jiraEmpty}</p>}
              {view.items.length > 0 && shownItems.length === 0 && (
                <p className="browse-note" data-testid="jira-view-empty">
                  {JIRA_TEXTS.emptyView}
                </p>
              )}
              {shownItems.length > 0 && (
                <JiraItemList
                  items={shownItems}
                  openKey={openKey}
                  onOpen={(key) => setOpenKey((current) => (current === key ? null : key))}
                  renderActions={(item) => (
                    <JiraItemActions
                      item={item}
                      projectKey={target}
                      onSessionLost={onSessionLost}
                      onDone={reloadAfterWrite}
                    />
                  )}
                />
              )}
              {view.items.length > 0 && (
                <p className="browse-note jira-foot" data-testid="jira-shown">
                  {JIRA_TEXTS.shown(shownItems.length, view.items.length)}
                </p>
              )}
              {view.nextBefore && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  data-testid="jira-load-older"
                  disabled={loadingOlder}
                  onClick={loadOlder}
                >
                  {BROWSE_TEXTS.loadOlder}
                </button>
              )}
            </Card>
          </>
        )}
      </PageShell>
    </div>
  );
}

/** The tab of one project: a new project starts from a clean state (the key). */
export default function JiraTab({ target = null, onSelectTarget, onSessionLost, currentUser = null, onAskQuestion }) {
  const [jump, setJump] = useState(null); // the task a search result points to (kept while the tab is rebuilt)
  const counter = useRef(0);
  const pick = (result) => {
    counter.current += 1;
    setJump({ project: result.project, key: result.key, n: counter.current });
    if (result.project !== target) onSelectTarget?.(result.project);
  };
  return (
    <JiraTabInner
      key={target || ''}
      target={target}
      jump={jump}
      onJumpDone={(n) => setJump((current) => (current?.n === n ? null : current))}
      onSelectTarget={onSelectTarget}
      onPickResult={pick}
      onSessionLost={onSessionLost}
      currentUser={currentUser}
      onAskQuestion={onAskQuestion}
    />
  );
}
