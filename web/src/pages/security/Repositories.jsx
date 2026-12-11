import Badge from '../../components/Badge';
import Button from '../../components/Button';
import EmptyState from '../../components/EmptyState';
import ErrorBox from '../../components/ErrorBox';
import { VerdictCard } from '../../SecurityExplain';
import { PageHead, ResourceState } from './shared';

export const NOT_CONFIGURED_TEXT = 'GitHub is not set up on the server.';
export const EMPTY_REPOS_TEXT = 'No repositories yet. They appear after the next sync.';

function blockedText(count) {
  return `${count} blocked ${count === 1 ? 'repository' : 'repositories'}`;
}

function statusInfo(status) {
  if (status === 'allowed') return { label: 'Allowed', tone: 'ok' };
  return { label: 'Not added', tone: 'neutral' };
}

function RepoRow({ repo, onAdd, onRemove, busyRepoId }) {
  const info = statusInfo(repo.status);
  const busy = busyRepoId !== null && busyRepoId !== undefined && busyRepoId === repo.repo_id;
  const collaborators = Number(repo.collaborators) || 0;
  return (
    <li className="repo-row" data-testid="repo-row">
      <div className="repo-row-main">
        <strong>{repo.full_name}</strong>
        <span className="mini-muted">
          {collaborators} {collaborators === 1 ? 'collaborator' : 'collaborators'}
        </span>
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
export function ReposTab({ repos, onAdd, onRemove, busyRepoId = null, actionError = null }) {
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

      <ResourceState resource={repos} what="repositories">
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
