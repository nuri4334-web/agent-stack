import { useCallback, useEffect, useRef, useState } from 'react';
import { getGithubRepoMap, getGithubRepos } from '../api';
import BrowseText from '../components/BrowseText';
import Card from '../components/Card';
import GitHubFile from '../components/GitHubFile';
import Mascot from '../components/Mascot';
import PageShell from '../components/PageShell';
import TabSearch from '../components/TabSearch';
import {
  BROWSE_TEXTS,
  GITHUB_FILE_TEXTS,
  GITHUB_TEXTS,
  defaultExpanded,
  folderPaths,
  mapRows,
  mapStatusText,
  repoAskHint,
  visibleMapRows,
} from '../browse';
import { formatLocalTime } from '../format';
import Icon from '../Icon';
import { GITHUB_PAGE_TEXTS } from '../redesignTexts';
import { ProviderIcon, SearchBox, SideMenuGroup, StatusPill } from '../ui';

/**
 * The lines of a repository map: the repo line first, then folders and files in path order (plain text only).
 * A folder row is a toggle (`aria-expanded`) that hides or shows everything below it. `expanded` is the set of open
 * folder paths (null = the default: all open for a small map, all closed for a big one); `onExpandedChange` gets the
 * new set. With `onOpenFile`, the name of a file (not a folder) opens the file view (S6-28).
 */
export function GitHubMapList({ lines = [], onOpenFile, expanded = null, onExpandedChange, showOverview = true }) {
  const { overview, rows } = mapRows(lines);
  const open = expanded instanceof Set ? expanded : defaultExpanded(rows);
  const shown = visibleMapRows(rows, open);
  const folders = folderPaths(rows);
  const change = (next) => onExpandedChange?.(new Set(next));
  const toggle = (path) => {
    const next = new Set(open);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    change(next);
  };
  return (
    <div data-testid="github-map">
      {showOverview && overview !== null && (
        <p className="browse-body" data-testid="github-map-overview">
          <BrowseText text={overview} />
        </p>
      )}
      {folders.length > 0 && (
        <div className="browse-map-tools">
          <button type="button" className="link-button" data-testid="github-expand-all" onClick={() => change(folders)}>
            {GITHUB_TEXTS.expandAll}
          </button>
          <button type="button" className="link-button" data-testid="github-collapse-all" onClick={() => change([])}>
            {GITHUB_TEXTS.collapseAll}
          </button>
        </div>
      )}
      <div className="map-head" aria-hidden="true">
        <span>{GITHUB_PAGE_TEXTS.colName}</span>
        <span>{GITHUB_PAGE_TEXTS.colDescription}</span>
      </div>
      <ul className="browse-list browse-map">
        {shown.map((row) => {
          const withheld = row.line === GITHUB_FILE_TEXTS.withheld;
          const indent = { paddingLeft: `${row.depth * 16}px` };
          const label = (
            <>
              {row.isFolder && <Icon name={open.has(row.path) ? 'chevronDown' : 'chevron'} size={14} className="map-chevron" />}
              <Icon name={row.isFolder ? 'folder' : 'file'} size={18} className={row.isFolder ? 'map-icon map-icon-folder' : 'map-icon'} />
              <span className="map-name">{row.name}</span>
              {withheld && <Icon name="lock" size={14} className="map-lock" />}
            </>
          );
          return (
            <li key={row.path} className="browse-message browse-map-row" data-testid={`github-map-row-${row.path}`}>
              {row.isFolder ? (
                <button
                  type="button"
                  className="browse-author browse-map-path browse-map-open browse-map-folder"
                  title={row.path}
                  style={indent}
                  aria-expanded={open.has(row.path)}
                  data-testid={`github-toggle-${row.path}`}
                  onClick={() => toggle(row.path)}
                >
                  {label}
                </button>
              ) : onOpenFile ? (
                <button
                  type="button"
                  className="browse-author browse-map-path browse-map-open"
                  title={row.path}
                  style={indent}
                  data-testid={`github-open-${row.path}`}
                  onClick={() => onOpenFile(row.path)}
                >
                  {label}
                </button>
              ) : (
                <span className="browse-author browse-map-path" title={row.path} style={indent}>
                  {label}
                </span>
              )}
              {withheld ? (
                <span className="browse-map-line map-withheld">
                  <StatusPill tone="ok" icon="shieldCheck">
                    {GITHUB_PAGE_TEXTS.securityCheck}
                  </StatusPill>
                  <span className="sr-only">{row.line}</span>
                </span>
              ) : (
                <span className="browse-body browse-map-line">
                  <BrowseText text={row.line} />
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function GitHubTabInner({ target, jump, onJumpDone, onSelectTarget, onPickResult, onSessionLost, onAskQuestion }) {
  const [repos, setRepos] = useState(null);
  const [reposError, setReposError] = useState(false);
  const [view, setView] = useState({ phase: target ? 'loading' : 'idle', map: null });
  const [listTick, setListTick] = useState(0);
  const [pageTick, setPageTick] = useState(0);
  const [expanded, setExpanded] = useState(null); // null = the default; kept while a file is open (no browser storage)
  const [openFile, setOpenFile] = useState(jump && jump.repo === target ? jump.path : null);
  const [focusLine, setFocusLine] = useState(jump && jump.repo === target ? jump.line : null); // from a line result
  const [repoFilter, setRepoFilter] = useState('');
  const [askDraft, setAskDraft] = useState('');
  const jumpN = jump ? jump.n : 0;
  const [seenJump, setSeenJump] = useState(jumpN);
  if (jump && jump.repo === target && seenJump !== jumpN) {
    // A search result points to a file of this repository: open it (a result of another repository rebuilds the tab).
    setSeenJump(jumpN);
    setOpenFile(jump.path);
    setFocusLine(jump.line);
  }
  useEffect(() => {
    if (jump && jump.repo === target) onJumpDone?.(jump.n);
  }, [jump, target, onJumpDone]);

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

  useEffect(() => {
    let cancelled = false;
    getGithubRepos().then(
      (list) => {
        if (!cancelled) setRepos(list);
      },
      (err) => {
        if (!cancelled && !lostSession(err)) setReposError(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [listTick, lostSession]);

  useEffect(() => {
    if (!target) return undefined;
    let cancelled = false;
    getGithubRepoMap(target).then(
      (map) => {
        if (!cancelled) setView({ phase: 'ready', map });
      },
      (err) => {
        if (cancelled || lostSession(err)) return;
        setView({ phase: err?.status === 404 ? 'notFound' : 'error', map: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target, pageTick, lostSession]);

  const retryList = () => {
    setReposError(false);
    setListTick((tick) => tick + 1);
  };

  const reload = () => {
    setView({ phase: 'loading', map: null });
    setPageTick((tick) => tick + 1);
  };

  const repoList = Array.isArray(repos) ? repos : [];
  const map = view.map;
  const notReady = map ? mapStatusText(map.map_status) : null;
  const filterText = repoFilter.trim().toLowerCase();
  const shownRepos = filterText ? repoList.filter((name) => name.toLowerCase().includes(filterText)) : repoList;
  const overview = map ? mapRows(map.lines).overview : null;
  const ready = view.phase === 'ready' && map;

  const ask = (text) => {
    const body = typeof text === 'string' ? text.trim() : '';
    if (!target || !body) return;
    onAskQuestion?.(`repo:${target} ${body}`);
  };

  const sidebar = (
    <>
      <h2 className="side-heading shell-title">
        <ProviderIcon provider="github" size={26} />
        GitHub
      </h2>
      <SearchBox
        label={GITHUB_PAGE_TEXTS.filterLabel}
        placeholder={GITHUB_PAGE_TEXTS.filterPlaceholder}
        data-testid="github-repo-filter"
        value={repoFilter}
        onChange={(event) => setRepoFilter(event.target.value)}
      />
      <SideMenuGroup
        title={GITHUB_PAGE_TEXTS.reposTitle}
        ariaLabel={GITHUB_PAGE_TEXTS.reposLabel}
        className="browse-targets"
        items={shownRepos.map((name) => ({
          id: name,
          label: name,
          leading: <Icon name="repo" size={18} />,
          active: name === target,
          onSelect: () => onSelectTarget?.(name),
          attrs: { 'data-testid': `github-repo-${name}` },
        }))}
      />
      {filterText && repoList.length > 0 && shownRepos.length === 0 && (
        <p className="browse-note" data-testid="github-repo-filter-empty">
          {GITHUB_PAGE_TEXTS.filterEmpty}
        </p>
      )}
      <select
        className="browse-select"
        aria-label="Repository"
        data-testid="github-repo-select"
        value={target || ''}
        onChange={(event) => event.target.value && onSelectTarget?.(event.target.value)}
      >
        <option value="">{GITHUB_TEXTS.chooseRepo}</option>
        {repoList.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {repos !== null && repoList.length === 0 && (
        <p className="browse-note" data-testid="github-no-repos">
          {GITHUB_TEXTS.noRepos}
        </p>
      )}
      {reposError && (
        <p className="browse-note" role="alert">
          {BROWSE_TEXTS.loadError}{' '}
          <button type="button" className="link-button" onClick={retryList}>
            {BROWSE_TEXTS.retry}
          </button>
        </p>
      )}
    </>
  );

  const aside = target ? (
    <section className="aside-card aside-card-lime" aria-label={GITHUB_PAGE_TEXTS.askTitle}>
      <div className="aside-head">
        <Mascot pose="wave" size={56} />
        <h2 className="aside-title">{GITHUB_PAGE_TEXTS.askTitle}</h2>
      </div>
      {ready && (
        <p className="aside-card-note" data-testid="github-hint">
          {repoAskHint(target)}
        </p>
      )}
      <p className="aside-card-note">{GITHUB_PAGE_TEXTS.askHint}</p>
      <ul className="ask-list">
        {GITHUB_PAGE_TEXTS.askSuggestions.map((text) => (
          <li key={text}>
            <button type="button" className="ask-suggestion" data-testid="github-ask-suggestion" onClick={() => ask(text)}>
              <Icon name="sourceCode" size={18} />
              <span>{text}</span>
              <Icon name="arrowRight" size={16} />
            </button>
          </li>
        ))}
      </ul>
      <div className="ask-box">
        <input
          type="text"
          className="ask-input"
          data-testid="github-ask-input"
          placeholder={GITHUB_PAGE_TEXTS.askPlaceholder}
          aria-label={GITHUB_PAGE_TEXTS.askPlaceholder}
          value={askDraft}
          maxLength={300}
          onChange={(event) => setAskDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              ask(askDraft);
            }
          }}
        />
        <button type="button" className="ask-go" data-testid="github-ask-go" disabled={askDraft.trim() === ''} onClick={() => ask(askDraft)}>
          <Icon name="arrowRight" size={16} />
          <span className="sr-only">{GITHUB_PAGE_TEXTS.askButton}</span>
        </button>
      </div>
    </section>
  ) : null;

  return (
    <div data-testid="github-tab">
      <PageShell
        sidebar={sidebar}
        aside={aside}
        sidebarLabel={GITHUB_PAGE_TEXTS.reposLabel}
        asideLabel={GITHUB_PAGE_TEXTS.assistantLabel}
        className="browse-shell github-shell"
      >
        {!target ? (
          <Card className="browse-main github-files">
            <TabSearch tab="github" onPick={onPickResult} onSessionLost={onSessionLost} />
            <div className="browse-empty">
              <Mascot pose="wave" size={120} />
              <h2 className="browse-title">{GITHUB_PAGE_TEXTS.pickTitle}</h2>
              <p className="browse-note">{GITHUB_TEXTS.chooseRepo}</p>
            </div>
          </Card>
        ) : (
          <>
            <header className="github-head">
              <h2 className="browse-title github-head-title">
                <ProviderIcon provider="github" size={30} />
                {target}
              </h2>
              {overview !== null && (
                <p className="browse-body github-head-desc" data-testid="github-map-overview">
                  <BrowseText text={overview} />
                </p>
              )}
            </header>
            <Card className="browse-main github-files">
              <h3 className="github-files-title">{GITHUB_PAGE_TEXTS.filesTitle}</h3>
              <TabSearch tab="github" onPick={onPickResult} onSessionLost={onSessionLost} />
              {view.phase === 'loading' && <p className="browse-note">{BROWSE_TEXTS.loading}</p>}
              {view.phase === 'notFound' && <p className="browse-note">{BROWSE_TEXTS.notFound}</p>}
              {view.phase === 'error' && (
                <p className="browse-note" role="alert">
                  {BROWSE_TEXTS.loadError}{' '}
                  <button type="button" className="link-button" data-testid="github-retry" onClick={reload}>
                    {BROWSE_TEXTS.retry}
                  </button>
                </p>
              )}
              {ready && openFile !== null && (
                <GitHubFile
                  key={`${openFile}:${focusLine ?? ''}`}
                  repo={target}
                  path={openFile}
                  focusLine={focusLine}
                  onBack={() => {
                    setOpenFile(null);
                    setFocusLine(null);
                  }}
                  onSessionLost={onSessionLost}
                />
              )}
              {ready && openFile === null && (
                <>
                  {notReady && (
                    <p className="browse-note" data-testid="github-map-status">
                      {notReady}
                    </p>
                  )}
                  {map.map_updated_at && (
                    <p className="browse-meta browse-note" data-testid="github-map-updated">
                      {GITHUB_TEXTS.mapUpdated} {formatLocalTime(map.map_updated_at)}
                    </p>
                  )}
                  {map.lines.length > 0 ? (
                    <GitHubMapList
                      lines={map.lines}
                      showOverview={false}
                      onOpenFile={(path) => {
                        setFocusLine(null);
                        setOpenFile(path);
                      }}
                      expanded={expanded}
                      onExpandedChange={setExpanded}
                    />
                  ) : (
                    !notReady && (
                      <p className="browse-note" data-testid="github-map-empty">
                        {GITHUB_TEXTS.mapEmpty}
                      </p>
                    )
                  )}
                </>
              )}
            </Card>
          </>
        )}
      </PageShell>
    </div>
  );
}

/** The tab of one repository: a new repository starts from a clean state (the key). */
export default function GitHubTab({ target = null, onSelectTarget, onSessionLost, onAskQuestion }) {
  const [jump, setJump] = useState(null); // the file a search result points to (kept while the tab is rebuilt)
  const counter = useRef(0);
  const done = useCallback((n) => setJump((current) => (current?.n === n ? null : current)), []);
  const pick = (result) => {
    counter.current += 1;
    setJump({ repo: result.repo, path: result.path, line: result.type === 'line' ? result.line_no : null, n: counter.current });
    if (result.repo !== target) onSelectTarget?.(result.repo);
  };
  return (
    <GitHubTabInner
      key={target || ''}
      target={target}
      jump={jump}
      onJumpDone={done}
      onSelectTarget={onSelectTarget}
      onPickResult={pick}
      onSessionLost={onSessionLost}
      onAskQuestion={onAskQuestion}
    />
  );
}
