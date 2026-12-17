import { useCallback, useEffect, useState } from 'react';
import { getGithubRepoMap, getGithubRepos } from '../api';
import BrowseText from '../components/BrowseText';
import Card from '../components/Card';
import GitHubFile from '../components/GitHubFile';
import {
  BROWSE_TEXTS,
  GITHUB_TEXTS,
  defaultExpanded,
  folderPaths,
  mapRows,
  mapStatusText,
  repoAskHint,
  visibleMapRows,
} from '../browse';
import { formatLocalTime } from '../format';

/**
 * The lines of a repository map: the repo line first, then folders and files in path order (plain text only).
 * A folder row is a toggle (`aria-expanded`) that hides or shows everything below it. `expanded` is the set of open
 * folder paths (null = the default: all open for a small map, all closed for a big one); `onExpandedChange` gets the
 * new set. With `onOpenFile`, the name of a file (not a folder) opens the file view (S6-28).
 */
export function GitHubMapList({ lines = [], onOpenFile, expanded = null, onExpandedChange }) {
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
      {overview !== null && (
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
      <ul className="browse-list browse-map">
        {shown.map((row) => (
          <li key={row.path} className="browse-message browse-map-row" data-testid={`github-map-row-${row.path}`}>
            {row.isFolder ? (
              <button
                type="button"
                className="browse-author browse-map-path browse-map-open browse-map-folder"
                title={row.path}
                style={{ paddingLeft: `${row.depth * 16}px` }}
                aria-expanded={open.has(row.path)}
                data-testid={`github-toggle-${row.path}`}
                onClick={() => toggle(row.path)}
              >
                {open.has(row.path) ? '\u25BE' : '\u25B8'} {row.name}
              </button>
            ) : onOpenFile ? (
              <button
                type="button"
                className="browse-author browse-map-path browse-map-open"
                title={row.path}
                style={{ paddingLeft: `${row.depth * 16}px` }}
                data-testid={`github-open-${row.path}`}
                onClick={() => onOpenFile(row.path)}
              >
                {row.name}
              </button>
            ) : (
              <span
                className="browse-author browse-map-path"
                title={row.path}
                style={{ paddingLeft: `${row.depth * 16}px` }}
              >
                {row.name}
              </span>
            )}
            <span className="browse-body browse-map-line">
              <BrowseText text={row.line} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GitHubTabInner({ target, onSelectTarget, onSessionLost }) {
  const [repos, setRepos] = useState(null);
  const [reposError, setReposError] = useState(false);
  const [view, setView] = useState({ phase: target ? 'loading' : 'idle', map: null });
  const [listTick, setListTick] = useState(0);
  const [pageTick, setPageTick] = useState(0);
  const [openFile, setOpenFile] = useState(null);
  const [expanded, setExpanded] = useState(null); // null = the default; kept while a file is open (no browser storage)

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

  return (
    <div className="browse-page" data-testid="github-tab">
      <aside className="browse-side">
        <h2 className="browse-title">GitHub</h2>
        <ul className="browse-targets">
          {repoList.map((name) => (
            <li key={name}>
              <button
                type="button"
                className={`browse-target ${name === target ? 'browse-target-active' : ''}`}
                aria-current={name === target ? 'true' : undefined}
                data-testid={`github-repo-${name}`}
                onClick={() => onSelectTarget?.(name)}
              >
                {name}
              </button>
            </li>
          ))}
        </ul>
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
      </aside>

      <Card className="browse-main">
        {!target ? (
          <p className="browse-note">{GITHUB_TEXTS.chooseRepo}</p>
        ) : (
          <>
            <h2 className="browse-title">{target}</h2>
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
            {view.phase === 'ready' && openFile !== null && (
              <GitHubFile
                key={openFile}
                repo={target}
                path={openFile}
                onBack={() => setOpenFile(null)}
                onSessionLost={onSessionLost}
              />
            )}
            {view.phase === 'ready' && map && openFile === null && (
              <>
                <p className="browse-note" data-testid="github-hint">
                  {repoAskHint(target)}
                </p>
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
                  <GitHubMapList lines={map.lines} onOpenFile={setOpenFile} expanded={expanded} onExpandedChange={setExpanded} />
                ) : (
                  !notReady && (
                    <p className="browse-note" data-testid="github-map-empty">
                      {GITHUB_TEXTS.mapEmpty}
                    </p>
                  )
                )}
              </>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

/** The tab of one repository: a new repository starts from a clean state (the key). */
export default function GitHubTab({ target = null, onSelectTarget, onSessionLost }) {
  return (
    <GitHubTabInner key={target || ''} target={target} onSelectTarget={onSelectTarget} onSessionLost={onSessionLost} />
  );
}
