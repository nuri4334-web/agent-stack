import Badge from '../../components/Badge';
import EmptyState from '../../components/EmptyState';
import {
  actionStatusTone,
  formatActionKindLabel,
  normalizeAdminActionRow,
} from '../../actions';
import { formatLocalTime } from '../../format';
import { PageHead, ResourceState } from './shared';

const EMPTY_ACTIONS_TEXT = 'No actions recorded yet.';

function resolveActionsResource(actionsProp, resourceProp, itemsProp) {
  const candidate = actionsProp ?? resourceProp ?? itemsProp;
  if (Array.isArray(candidate)) {
    return { status: 'ok', data: candidate };
  }
  if (candidate && typeof candidate === 'object') {
    if (typeof candidate.status === 'string') {
      return candidate;
    }
    if (Array.isArray(candidate.actions)) {
      return { status: 'ok', data: candidate.actions };
    }
  }
  return candidate;
}

function extractActionRows(data) {
  const rawList = Array.isArray(data)
    ? data
    : Array.isArray(data?.actions)
      ? data.actions
      : [];
  return rawList.map(normalizeAdminActionRow).filter(Boolean);
}

/**
 * Admin "Actions" tab (API contract v7, section 9l / C7).
 * Shows strictly the C7 metadata columns — never payload, title, text, fields, diff, or URLs.
 */
export function ActionsTab({ actions, resource, items }) {
  const resolved = resolveActionsResource(actions, resource, items);

  return (
    <div className="tab-panel" data-testid="admin-actions-tab">
      <PageHead
        title="Actions"
        lead="Every proposed and decided action across Slack, Jira, and GitHub. Shows only who requested and approved each action and its outcome — never titles, messages, or diffs."
      />

      <ResourceState resource={resolved} what="actions">
        {(data) => {
          const rows = extractActionRows(data);
          if (rows.length === 0) {
            return <EmptyState icon="shieldCheck" text={EMPTY_ACTIONS_TEXT} />;
          }

          return (
            <div className="table-container">
              <table className="events-table actions-table" data-testid="admin-actions-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Kind</th>
                    <th>Origin</th>
                    <th>Requested by</th>
                    <th>Approver</th>
                    <th>Status</th>
                    <th>Result</th>
                    <th>Error code</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, idx) => {
                    const rowKey = row.id || `${row.created_at || 'row'}-${idx}`;
                    const kindLabel = formatActionKindLabel(row.kind);
                    const isFailed = row.status === 'failed';
                    return (
                      <tr
                        key={rowKey}
                        data-testid="admin-action-row"
                        data-action-id={row.id || undefined}
                        className={isFailed ? 'row-stopped' : undefined}
                      >
                        <td className="nowrap">
                          <span>{row.created_at ? formatLocalTime(row.created_at) : '—'}</span>
                          {row.decided_at && (
                            <span className="cell-note">
                              Decided {formatLocalTime(row.decided_at)}
                            </span>
                          )}
                        </td>
                        <td className="nowrap">
                          <span className="strong">{kindLabel}</span>
                          {row.kind && kindLabel !== row.kind && (
                            <span className="cell-note mono">{row.kind}</span>
                          )}
                        </td>
                        <td className="mono nowrap">{row.origin || '—'}</td>
                        <td className="strong nowrap">{row.requested_by || '—'}</td>
                        <td className="strong nowrap">{row.approver || '—'}</td>
                        <td className="nowrap">
                          <Badge tone={actionStatusTone(row.status)}>
                            {row.status || '—'}
                          </Badge>
                        </td>
                        <td className="mono nowrap">{row.result_ref || '—'}</td>
                        <td className={`mono nowrap ${isFailed && row.error_code ? 'text-danger' : ''}`}>
                          {row.error_code || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        }}
      </ResourceState>
    </div>
  );
}

export default ActionsTab;
