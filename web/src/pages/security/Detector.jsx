import ScoreBar from '../../components/ScoreBar';
import { formatShortTime as formatTime } from '../../format';
import { detectorSummary, detectorVerdict, formatTargetLabel } from '../../explain';
import { VerdictCard } from '../../SecurityExplain';
import { PageHead, ResourceState } from './shared';

function Ring({ value, label }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <span className="ring" style={{ '--p': pct }} role="img" aria-label={`${label}: ${pct}%`}>
      <span className="ring-value">{pct}%</span>
    </span>
  );
}

export function DetectorTab({ detector, maskedTexts = [], onOpenRequest }) {
  const fallbackRemoved = (Array.isArray(maskedTexts) ? maskedTexts : [])
    .filter((t) => t.kind === 'removed_suspicious')
    .map((t) => ({
      request_id: t.request_id,
      created_at: t.created_at,
      source: t.source || 'slack',
      channel: t.channel,
      score: typeof t.score === 'number' ? t.score : null,
      rule_hit: Boolean(t.rule_hit),
      removed: true,
    }));

  return (
    <div className="tab-panel">
      <PageHead
        title="Hidden instruction detector"
        lead="Reads every selected message and removes the ones that try to give the AI secret commands."
      />
      <ResourceState resource={detector} what="the detector status">
        {(data) => {
          const det = detectorSummary(data);
          const recent = Array.isArray(data?.recent) ? data.recent : fallbackRemoved;
          return (
            <>
              <div className="panel-grid">
                <section className="panel">
                  <h3>Status</h3>
                  <VerdictCard
                    tone={det.tone}
                    icon={det.ready ? 'radar' : 'alert'}
                    pulse={det.ready}
                    title={det.label}
                    text={
                      det.ready
                        ? `If it stops working, no message is sent to the AI until it is back. Removal threshold: ${det.threshold.toFixed(2)}.`
                        : 'Questions get a 503 error until it works again.'
                    }
                  />
                </section>
                <section className="panel">
                  <h3>Last test</h3>
                  {det.measurement ? (
                    <div className="measure">
                      <div className="measure-item">
                        <Ring value={det.measurement.catchRate} label="Caught" />
                        <span>
                          <strong>
                            Caught {det.measurement.caught} of {det.measurement.injections}
                          </strong>{' '}
                          messages with hidden instructions
                        </span>
                      </div>
                      <div className="measure-item">
                        <Ring value={1 - det.measurement.falseAlarmRate} label="Normal messages left alone" />
                        <span>
                          <strong>
                            {det.measurement.falseAlarms} false alarm
                            {det.measurement.falseAlarms === 1 ? '' : 's'}
                          </strong>{' '}
                          in {det.measurement.normal} normal messages
                        </span>
                      </div>
                      <p className="mini-muted">
                        Measured {formatTime(det.measurement.measuredAt)} on {det.measurement.total}{' '}
                        test messages. Only counts are shown; the test messages stay private.
                      </p>
                    </div>
                  ) : (
                    <p className="mini-muted">Not measured yet.</p>
                  )}
                </section>
              </div>

              <section className="panel">
                <h3>Recent detector scores</h3>
                <p className="panel-note">
                  Scores of recently checked messages against the {det.threshold.toFixed(2)}{' '}
                  threshold. Only scores are shown here; full masked text for removed messages is
                  under Flagged messages.
                </p>
                {recent.length === 0 ? (
                  <p className="mini-muted">No messages have been scored yet.</p>
                ) : (
                  <ul className="score-list">
                    {recent.map((item, i) => {
                      const verdict = detectorVerdict(item);
                      const hasScore = typeof item.score === 'number' && Number.isFinite(item.score);
                      const target = formatTargetLabel(item.channel, item.source) || '—';
                      return (
                        <li
                          key={`${item.request_id || 'req'}-${item.created_at || ''}-${i}`}
                          className="score-row score-row-recent"
                          style={{ '--i': i }}
                        >
                          <span className="score-target">
                            <span
                              className={`chip-status ${item.source === 'jira' ? 'source-jira' : 'chip-neutral'}`}
                            >
                              {item.source === 'jira' ? 'Jira' : item.source === 'github' ? 'GitHub' : 'Slack'}
                            </span>
                            <span className="mono">{target}</span>
                          </span>
                          <span className={`chip-status chip-${verdict.tone}`}>{verdict.label}</span>
                          <span className="score-bar-cell">
                            {hasScore ? (
                              <ScoreBar score={item.score} threshold={det.threshold} showValue />
                            ) : (
                              <span className="muted">No score</span>
                            )}
                          </span>
                          <span className="score-actions">
                            <span className="muted nowrap">{formatTime(item.created_at)}</span>
                            {item.request_id && onOpenRequest && (
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => onOpenRequest(item.request_id)}
                              >
                                Inspect
                              </button>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          );
        }}
      </ResourceState>
    </div>
  );
}

export default DetectorTab;
