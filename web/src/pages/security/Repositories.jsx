import Badge from '../../components/Badge';
import Button from '../../components/Button';
import EmptyState from '../../components/EmptyState';
import ErrorBox from '../../components/ErrorBox';
import { formatShortTime } from '../../format';
import { VerdictCard } from '../../SecurityExplain';
import { PageHead, ResourceState } from './shared';

export const NOT_CONFIGURED_TEXT = 'GitHub is not set up on the server.';
export const EMPTY_REPOS_TEXT = 'No repositories yet. They appear after the next sync.';

/** The note after a successful Add (S6-02): whether the sync started now or one was already running. */
// eslint-disable-next-line react-refresh/only-export-components
export function addNoticeText(started) {
  if (started === true) {
    return 'Added. Collaborators are being read from GitHub; people can ask about it in a moment.';
  }
  return 'Added. A sync is already running; collaborators arrive with the next sync (within 5 minutes).';
}

/** The map status next to an allowed repository (S6-03). */
// eslint-disable-next-line react-refresh/only-export-components
export function mapStatusText(status) {
  if (status === 'building') return 'Writing the repo map…';
  if (status === 'ready') return 'Repo map ready';
  if (status === 'error') return 'Repo map failed';
  return '';
}

const RUN_LABELS = { ok: 'OK', error: 'Error', skipped: 'Skipped' };

/** "Last sync: <time> · <label>" from the section 9k run object; never the error kind. */
// eslint-disable-next-line react-refresh/only-export-components
export function lastSyncText(run) {
  if (!run || typeof run !== 'object') return 'Last sync: never';
  const label = RUN_LABELS[run.result] || 'Running';
  const moment = run.finished_at || run.started_at;
  const time = moment ? formatShortTime(moment) : '—';
  return `Last sync: ${time} · ${label}`;
}

function blockedText(count) {
  return `${count} blocked ${count === 1 ? 'repository' : 'repositories'}`;
}

function statusInfo(status) {
  if (status === 'allowed') return { label: 'Allowed', tone: 'ok' };
  return { label: 'Not added', tone: 'neutral' };
}

function RepoRow({ repo, onAdd, onRemove, onOpenMap, busyRepoId }) {
  const info = statusInfo(repo.status);
  const busy = busyRepoId !== null && busyRepoId !== undefined && busyRepoId === repo.repo_id;
  const collaborators = Number(repo.collaborators) || 0;
  return (
    <li className="repo-row" data-testid="repo-row">
      <div className="repo-row-main">
        {repo.status === 'allowed' ? (
          <button
            type="button"
            className="repo-open-map"
            data-testid="repo-open-map"
            onClick={() => onOpenMap?.(repo.repo_id)}
          >
            {repo.full_name}
          </button>
        ) : (
          <strong>{repo.full_name}</strong>
        )}
        <span className="mini-muted">
          {collaborators} {collaborators === 1 ? 'collaborator' : 'collaborators'}
        </span>
        {repo.status === 'allowed' && mapStatusText(repo.map_status) && (
          <span className="mini-muted" data-testid="repo-map-status">
            {mapStatusText(repo.map_status)}
          </span>
        )}
      </div>
      <Badge tone={info.tone}>{info.label}</Badge>
      {repo.status === 'allowed' ? (
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => onRemove?.(repo.repo_id)}>
          Remove
        </Button>
      ) : (
        <Button variant="primary" size="sm" disabled={busy} onClick={() => onAdd?.(repo.repo_id)}>
          Add
        </Button>
      )}
    </li>
  );
}

/** Admin "Repositories" tab (API contract v7, section 9m C4): the organization's repositories, Add and Remove. */
export function ReposTab({
  repos,
  onAdd,
  onRemove,
  onOpenMap,
  onRetry,
  busyRepoId = null,
  actionError = null,
  notice = null,
}) {
  return (
    <div className="tab-panel">
      <PageHead
        title="Repositories"
        lead="Which GitHub repositories the assistant may read. A person can ask about a repository only if they are a collaborator of it on GitHub."
      />

      {actionError && (
        <ErrorBox
          code={typeof actionError === 'object' ? actionError.code : 'SERVER_ERROR'}
          message={typeof actionError === 'string' ? actionError : actionError.message}
        />
      )}

      {typeof notice === 'string' && notice && (
        <p className="section-note" role="status" data-testid="repo-notice">
          {notice}
        </p>
      )}

      <ResourceState resource={repos} what="repositories" onRetry={onRetry} retryTestId="repositories-retry">
        {(data) => {
          const list = Array.isArray(data?.repos) ? data.repos : [];
          const blocked = Number(data?.blocked_count) || 0;
          return (
            <>
              {blocked > 0 && (
                <div className="blocked-summary-card" role="status">
                  <strong>{blockedText(blocked)}</strong>
                </div>
              )}
              {data?.configured !== false && (
                <p className="mini-muted" data-testid="repo-last-sync">
                  {lastSyncText(data?.last_sync)}
                </p>
              )}
              {data?.configured === false ? (
                <VerdictCard tone="neutral" icon="info" title={NOT_CONFIGURED_TEXT} text="" />
              ) : list.length === 0 ? (
                <EmptyState title={EMPTY_REPOS_TEXT} />
              ) : (
                <ul className="repo-list">
                  {list.map((repo) => (
                    <RepoRow
                      key={repo.repo_id}
                      repo={repo}
                      onAdd={onAdd}
                      onRemove={onRemove}
                      onOpenMap={onOpenMap}
                      busyRepoId={busyRepoId}
                    />
                  ))}
                </ul>
              )}
            </>
          );
        }}
      </ResourceState>
    </div>
  );
}

export default ReposTab;
