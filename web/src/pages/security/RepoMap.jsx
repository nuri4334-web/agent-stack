import { useState } from 'react';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import { formatShortTime } from '../../format';
import { MAP_EMPTY_TEXT, MAP_ERROR_WARNING } from '../../uiTexts';
import { mapStatusText } from './Repositories';
import { PageHead, ResourceState } from './shared';

export { MAP_EMPTY_TEXT, MAP_ERROR_WARNING };
export const MAP_LINE_REFUSED_TEXT = 'This line was refused by the security check.';

const TRIGGER_LABELS = { added: 'Built', auto: 'Updated', rebuild: 'Rebuilt' };

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

/** One line of the update history (S6-03): "Updated · 1 new file · 14:05". Counts and time only, never a path. */
// eslint-disable-next-line react-refresh/only-export-components
export function updateText(update) {
  const label = TRIGGER_LABELS[update?.trigger] || 'Updated';
  const time = formatShortTime(update?.created_at);
  if (update?.result === 'limit') return `Daily limit reached · ${time}`;
  if (update?.result === 'error') return `${label} failed · ${time}`;
  const parts = [];
  const added = Number(update?.files_new) || 0;
  const changed = Number(update?.files_changed) || 0;
  const deleted = Number(update?.files_deleted) || 0;
  if (added > 0) parts.push(plural(added, 'new file', 'new files'));
  if (changed > 0) parts.push(plural(changed, 'changed file', 'changed files'));
  if (deleted > 0) parts.push(plural(deleted, 'deleted file', 'deleted files'));
  return `${label} · ${parts.length > 0 ? parts.join(', ') : 'no file changes'} · ${time}`;
}

function saveErrorText(saveError) {
  if (!saveError) return '';
  if (typeof saveError === 'string') return saveError;
  if (saveError.code === 'MAP_LINE_REFUSED') return MAP_LINE_REFUSED_TEXT;
  return saveError.message || 'Could not save this line.';
}

function pathLabel(path) {
  return path === '' ? 'Repository' : path;
}

function depthOf(path) {
  if (path === '') return 0;
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  return trimmed.split('/').length - 1;
}

function EditBox({ line, path, saving, error, onSave, onCancel }) {
  const [text, setText] = useState(line.line);
  return (
    <div className="map-edit">
      <textarea
        className="text-input"
        rows={3}
        maxLength={300}
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-label={`Map line for ${pathLabel(path)}`}
      />
      {error && (
        <p className="map-edit-error" role="alert" data-testid="map-save-error">
          {error}
        </p>
      )}
      <div className="map-edit-actions">
        <Button variant="primary" size="sm" disabled={saving} onClick={() => onSave?.(path, text)}>
          Save
        </Button>
        <Button variant="secondary" size="sm" onClick={() => onCancel?.()}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function MapLine({ line, editingPath, savingPath, saveError, onEdit, onCancelEdit: cancel, onSave }) {
  const editing = editingPath === line.path;
  return (
    <li className="map-line" data-testid="map-line" style={{ paddingLeft: `${depthOf(line.path) * 16}px` }}>
      <div className="map-line-head">
        <span className="mono map-line-path">{pathLabel(line.path)}</span>
        {line.edited && <Badge tone="neutral">edited by admin</Badge>}
        {line.file_changed && <span className="mini-muted">file changed since your edit</span>}
        {!editing && (
          <Button variant="secondary" size="sm" onClick={() => onEdit?.(line.path)}>
            Edit
          </Button>
        )}
      </div>
      {editing ? (
        <EditBox
          line={line}
          path={line.path}
          saving={savingPath === line.path}
          error={saveErrorText(saveError)}
          onSave={onSave}
          onCancel={cancel}
        />
      ) : (
        <p className="map-line-text">{line.line}</p>
      )}
    </li>
  );
}

/** The repo map of one repository (S6-03): its lines, an editor for one line, Rebuild and the update history. */
export function RepoMapView({
  repo,
  map,
  onBack,
  onRebuild,
  onEdit,
  onCancelEdit: onCancel,
  onSave,
  onRetry,
  editingPath = null,
  savingPath = null,
  rebuildBusy = false,
  saveError = null,
  notice = null,
}) {
  return (
    <div className="tab-panel">
      <PageHead title={repo?.full_name || 'Repository'} lead="What is where in this repository, written by the assistant.">
        <div className="map-head-actions">
          <Button variant="secondary" size="sm" onClick={() => onBack?.()}>
            Back
          </Button>
          <Button variant="primary" size="sm" disabled={rebuildBusy} onClick={() => onRebuild?.()}>
            Rebuild
          </Button>
        </div>
      </PageHead>

      {typeof notice === 'string' && notice && (
        <p className="section-note" role="status" data-testid="map-notice">
          {notice}
        </p>
      )}

      <ResourceState resource={map} what="the repo map" onRetry={onRetry} retryTestId="repo-map-retry">
        {(data) => {
          const lines = Array.isArray(data?.lines) ? data.lines : [];
          const updates = Array.isArray(data?.updates) ? data.updates : [];
          const status = mapStatusText(data?.map_status);
          return (
            <>
              {status && (
                <p className="mini-muted" data-testid="map-status">
                  {status}
                </p>
              )}
              {data?.map_status === 'error' && lines.length > 0 && (
                <p className="section-note" role="status" data-testid="map-error-warning">
                  {MAP_ERROR_WARNING}
                </p>
              )}
              {lines.length === 0 ? (
                <p className="mini-muted" data-testid="map-empty">
                  {data?.map_status === 'building' ? 'Writing the repo map…' : MAP_EMPTY_TEXT}
                </p>
              ) : (
                <ul className="map-list">
                  {lines.map((line) => (
                    <MapLine
                      key={line.path}
                      line={line}
                      editingPath={editingPath}
                      savingPath={savingPath}
                      saveError={saveError}
                      onEdit={onEdit}
                      onCancelEdit={onCancel}
                      onSave={onSave}
                    />
                  ))}
                </ul>
              )}
              {updates.length > 0 && (
                <>
                  <h3 className="map-updates-title">Updates</h3>
                  <ul className="map-updates">
                    {updates.map((update) => (
                      <li key={update.id} data-testid="map-update">
                        {updateText(update)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          );
        }}
      </ResourceState>
    </div>
  );
}

export default RepoMapView;
