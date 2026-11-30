import Banner from '../../components/Banner';
import Button from '../../components/Button';
import ErrorBox from '../../components/ErrorBox';
import { formatShortTime as formatTime } from '../../format';
import { formatSyncRunSummary, isSyncRunActive } from '../../explain';
import { VerdictCard } from '../../SecurityExplain';
import { PageHead, ResourceState } from './shared';

function syncRunTone(run) {
  if (!run || run.result === 'skipped') return 'neutral';
  if (run.result === 'error') return 'stop';
  if (Number(run.failed_count) > 0) return 'warn';
  return 'ok';
}

function syncRunIcon(run) {
  const tone = syncRunTone(run);
  if (tone === 'ok') return 'check';
  if (tone === 'neutral') return 'clock';
  return 'alert';
}

function normalizeSyncSources(data) {
  if (data && (data.slack || data.jira)) {
    return {
      slackRun: data.slack?.last_sync || null,
      jiraConfigured: data.jira?.configured !== false,
      jiraRun: data.jira?.last_sync || null,
      legacyRunning: false,
    };
  }
  const legacyLast = data?.last_run
    ? {
        trigger: 'auto',
        started_at: data.last_run.started_at,
        finished_at: data.last_run.finished_at,
        result: data.last_run.decision === 'ok' ? 'ok' : 'error',
        ok_count: Number(data.last_run.channels_ok) || 0,
        failed_count: Number(data.last_run.channels_failed) || 0,
      }
    : null;
  return {
    slackRun: legacyLast,
    jiraConfigured: false,
    jiraRun: null,
    legacyRunning: Boolean(data?.running),
  };
}

function SourceSyncCard({ title, run, unitSingular, unitPlural, notConfigured = false, busy = false }) {
  const running = busy || isSyncRunActive(run);

  return (
    <section className="panel sync-panel">
      <div className="section-head">
        <h3>{title}</h3>
        {!notConfigured && <span className="chip-status chip-neutral">Every 5 minutes</span>}
      </div>
      {notConfigured ? (
        <VerdictCard
          tone="neutral"
          icon="info"
          title={`${title} is not connected yet`}
          text={`Configure ${title} credentials on the server to sync automatically every 5 minutes.`}
        />
      ) : running ? (
        <div className="sync-running" role="status">
          <span className="progress-indeterminate" />
          Syncing {title}…
        </div>
      ) : run ? (
        <VerdictCard
          tone={syncRunTone(run)}
          icon={syncRunIcon(run)}
          title={`Last sync ${formatTime(run.finished_at || run.started_at)}`}
          text={formatSyncRunSummary(run, unitSingular, unitPlural)}
        />
      ) : (
        <p className="mini-muted">No sync has run yet.</p>
      )}
    </section>
  );
}

export function SyncTab({
  sources,
  sync,
  onSync,
  syncBusy = false,
  syncError = null,
}) {
  const res = sources || sync;
  const loadedData =
    res && (res.status === 'ok' || res.status === 'refreshing') && res.data ? res.data : null;
  const previewNorm = loadedData ? normalizeSyncSources(loadedData) : null;
  const serverRunning = Boolean(
    previewNorm &&
      (previewNorm.legacyRunning ||
        isSyncRunActive(previewNorm.slackRun) ||
        (previewNorm.jiraConfigured && isSyncRunActive(previewNorm.jiraRun))),
  );
  const running = Boolean(syncBusy || serverRunning);
  const isConflict =
    syncError && typeof syncError === 'object' && syncError.code === 'SYNC_RUNNING';

  return (
    <div className="tab-panel">
      <PageHead
        title="Sync"
        lead="Copies channels, projects, permissions, and messages from Slack and Jira. Secrets are hidden on the way in. Automatic sync runs every 5 minutes."
      >
        <Button
          variant="primary"
          icon="refresh"
          disabled={running || !loadedData}
          loading={running}
          onClick={onSync}
        >
          {running ? 'Syncing…' : 'Sync now'}
        </Button>
      </PageHead>

      {syncError &&
        (isConflict ? (
          <Banner
            tone="warn"
            role="alert"
            title="A sync is already running"
            text={
              syncError.message || 'A sync is already running. Try again when it has finished.'
            }
          />
        ) : (
          <ErrorBox
            code={typeof syncError === 'object' ? syncError.code : 'SERVER_ERROR'}
            message={typeof syncError === 'string' ? syncError : syncError.message}
          />
        ))}

      <ResourceState resource={res} what="sync status">
        {(data) => {
          const { slackRun, jiraConfigured, jiraRun } = normalizeSyncSources(data);
          return (
            <div className="panel-grid">
              <SourceSyncCard
                title="Slack"
                run={slackRun}
                unitSingular="channel"
                unitPlural="channels"
                busy={syncBusy}
              />
              <SourceSyncCard
                title="Jira"
                run={jiraRun}
                unitSingular="project"
                unitPlural="projects"
                notConfigured={!jiraConfigured}
                busy={syncBusy && jiraConfigured}
              />
            </div>
          );
        }}
      </ResourceState>
    </div>
  );
}

export default SyncTab;
