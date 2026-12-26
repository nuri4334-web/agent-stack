import { useState } from 'react';
import EmptyState from '../../components/EmptyState';
import ScoreBar from '../../components/ScoreBar';
import { formatShortTime as formatTime } from '../../format';
import {
  FLAGGED_KINDS,
  countFlagged,
  formatSeenInRequests,
  formatTargetLabel,
  groupFlagged,
  sentFromMaskedTexts,
} from '../../explain';
import { KindChips, MaskedText, ToneIcon, VerdictCard } from '../../SecurityExplain';
import { PageHead } from './shared';

const SENT_KIND_INFO = {
  label: 'Sent to the AI',
  short: 'Masked prompt',
  tone: 'neutral',
  icon: 'eyeOff',
};

const FLAGGED_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'removed', label: 'Removed by detector' },
  { id: 'secret_masked', label: 'Secrets hidden in messages' },
  { id: 'question_secret', label: 'Secrets in questions' },
  { id: 'sent', label: 'Sent to the AI' },
];

function FlaggedCard({ item, index, onOpenRequest }) {
  const isSent = item.kind === 'sent';
  const info = isSent ? SENT_KIND_INFO : FLAGGED_KINDS[item.kind];
  if (!info) return null;
  const where = item.channel ? formatTargetLabel(item.channel, item.source) : null;
  const sourceLabel = item.source === 'jira' ? 'Jira' : item.source === 'slack' ? 'Slack' : item.source === 'github' ? 'GitHub' : null;
  const authorLabel = item.author
    ? item.kind === 'question_secret'
      ? `asked by ${item.author}`
      : item.author
    : null;
  const seenLabel = item.kind === 'removed' ? formatSeenInRequests(item.seenCount) : '';

  return (
    <li className={`flagged-card flagged-${info.tone}`} style={{ '--i': index }}>
      <div className="flagged-head">
        <ToneIcon tone={info.tone} name={info.icon} />
        <div className="flagged-title">
          <strong>{info.label}</strong>
          <span className="flagged-meta">
            {sourceLabel && (
              <span className={`chip-status ${item.source === 'jira' ? 'source-jira' : 'chip-neutral'}`}>
                {sourceLabel}
              </span>
            )}
            {where && <span className="flagged-where">{where}</span>}
            {authorLabel && <span>{authorLabel}</span>}
            {item.time && <span>{formatTime(item.time)}</span>}
            {seenLabel && (
              <span className="chip-status chip-neutral" data-testid="flagged-seen-count">
                {seenLabel}
              </span>
            )}
          </span>
        </div>
        <span className={`chip-status chip-${info.tone === 'neutral' ? 'neutral' : info.tone}`}>
          {info.short}
        </span>
      </div>
      {item.maskedText ? (
        <p className="flagged-text">
          <MaskedText text={item.maskedText} />
        </p>
      ) : (
        <p className="flagged-text flagged-text-gone">
          No copy of this text is stored here. Stored texts are deleted after 7 days by default; only the
          counts stay.
        </p>
      )}
      <div className="flagged-foot">
        <KindChips maskedKinds={item.kinds} />
        {item.score !== null && item.score !== undefined && (
          <span className="flagged-score">
            <ScoreBar score={item.score} />
            <strong>{Number(item.score).toFixed(2)}</strong>
          </span>
        )}
        {item.ruleHit && <span className="chip-status chip-stop">Matched a rule</span>}
        {item.requestId && onOpenRequest && (
          <button
            type="button"
            className="link-button"
            onClick={() => onOpenRequest(item.requestId)}
          >
            Open the question
          </button>
        )}
      </div>
    </li>
  );
}

function sortByTimeDesc(list) {
  return [...list].sort((a, b) => {
    const ta = a?.time ? new Date(a.time).getTime() : 0;
    const tb = b?.time ? new Date(b.time).getTime() : 0;
    return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
  });
}

/**
 * Everything the assistant kept away from the AI (and sanitized prompts sent to the AI),
 * always shown masked (K9). Reads /api/admin/flagged + /api/admin/masked-texts.
 */
export function FlaggedTab({
  items = [],
  sentItems,
  maskedTexts = [],
  fallback = false,
  loading = false,
  onOpenRequest,
  initialFilter = 'all',
}) {
  const [filter, setFilter] = useState(initialFilter);

  const groupedFlagged = groupFlagged(items);
  const counts = countFlagged(groupedFlagged);
  const sentList = Array.isArray(sentItems) ? sentItems : sentFromMaskedTexts(maskedTexts);

  const filterCounts = {
    all: counts.all + sentList.length,
    removed: counts.removed,
    secret_masked: counts.secret_masked,
    question_secret: counts.question_secret,
    sent: sentList.length,
  };

  let shown;
  if (filter === 'sent') {
    shown = sentList;
  } else if (filter === 'all') {
    shown = sentList.length > 0 ? sortByTimeDesc([...groupedFlagged, ...sentList]) : groupedFlagged;
  } else {
    shown = groupedFlagged.filter((it) => it.kind === filter);
  }

  return (
    <div className="tab-panel">
      <PageHead
        title="Flagged messages"
        lead="Secrets are always shown hidden. The real values are never stored. Masked prompts and removed messages are deleted after 7 days by default; the counts stay."
      />
      {fallback && (
        <VerdictCard
          tone="neutral"
          icon="chip"
          title="Showing only the messages the detector removed"
          text="Secrets hidden in Slack or Jira and secrets typed into questions appear here as soon as the server has GET /api/admin/flagged (API contract v6, S5-02)."
        />
      )}
      <div className="flagged-filters" role="tablist" aria-label="Filter flagged messages">
        {FLAGGED_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            className={`flagged-filter ${filter === f.id ? 'is-on' : ''}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            <span className="flagged-count">{filterCounts[f.id]}</span>
          </button>
        ))}
      </div>
      {loading && shown.length === 0 ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="Loading flagged messages">
          <span className="skeleton" />
          <span className="skeleton" />
        </div>
      ) : shown.length === 0 ? (
        <EmptyState
          icon="shield"
          text={
            filter === 'all'
              ? 'Nothing was blocked in the latest activity.'
              : filter === 'sent'
                ? 'No sanitized prompts sent to the AI in the latest activity.'
                : 'None of this kind in the latest activity.'
          }
        />
      ) : (
        <ul className="flagged-list">
          {shown.map((item, idx) => (
            <FlaggedCard key={item.key} item={item} index={idx} onOpenRequest={onOpenRequest} />
          ))}
        </ul>
      )}
    </div>
  );
}

export default FlaggedTab;
