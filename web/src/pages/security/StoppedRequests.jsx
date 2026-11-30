import { useState } from 'react';
import Icon from '../../Icon';
import Avatar from '../../components/Avatar';
import Button from '../../components/Button';
import EmptyState from '../../components/EmptyState';
import StatTile from '../../components/StatTile';
import { formatShortTime as formatTime } from '../../format';
import {
  STOPPED_CATEGORIES,
  extractStoppedRequests,
  filterStoppedRequests,
} from '../../explain';
import { MaskedText, MiniSteps } from '../../SecurityExplain';
import { PageHead } from './shared';

export function StoppedRequestsTab({ events, maskedTexts = [], loading = false, onOpenRequest }) {
  const [category, setCategory] = useState('all');
  const [personFilter, setPersonFilter] = useState('');
  const [channelFilter, setChannelFilter] = useState('');
  const [query, setQuery] = useState('');

  const allStopped = extractStoppedRequests(events, maskedTexts);
  const categoryCounts = { all: allStopped.length };
  for (const cat of STOPPED_CATEGORIES) {
    if (cat.id !== 'all') {
      categoryCounts[cat.id] = allStopped.filter((item) => item.category === cat.id).length;
    }
  }
  const people = [...new Set(allStopped.map((item) => item.person || 'Anonymous'))].sort();
  const channels = [...new Set(allStopped.map((item) => item.channel).filter(Boolean))].sort();
  const shown = filterStoppedRequests(allStopped, {
    category,
    person: personFilter,
    channel: channelFilter,
    query,
  });
  const hasFilters =
    category !== 'all' || Boolean(personFilter) || Boolean(channelFilter) || Boolean(query.trim());

  const clearFilters = () => {
    setCategory('all');
    setPersonFilter('');
    setChannelFilter('');
    setQuery('');
  };

  return (
    <div className="tab-panel" data-testid="stopped-requests-tab">
      <PageHead
        title="Stopped requests"
        lead="Every request blocked before or during AI handling: who asked, what channel or action was requested, which safety check stopped it, and why."
      />

      <div className="kpi-row">
        <StatTile
          label="Total stopped"
          value={allStopped.length}
          note="click to show all"
          tone="stop"
          icon="x"
          index={0}
          selected={category === 'all' && !personFilter && !channelFilter && !query}
          onClick={clearFilters}
        />
        <StatTile
          label="Access denied"
          value={categoryCounts.access || 0}
          note="channel or account rules"
          tone="stop"
          icon="lock"
          index={1}
          selected={category === 'access'}
          onClick={() => setCategory((prev) => (prev === 'access' ? 'all' : 'access'))}
        />
        <StatTile
          label="Sign-in & session"
          value={categoryCounts.auth || 0}
          note="unauthenticated or locked"
          tone="warn"
          icon="user"
          index={2}
          selected={category === 'auth'}
          onClick={() => setCategory((prev) => (prev === 'auth' ? 'all' : 'auth'))}
        />
        <StatTile
          label="Safety / detector"
          value={categoryCounts.safety || 0}
          note="detector down or blocked"
          tone="warn"
          icon="radar"
          index={3}
          selected={category === 'safety'}
          onClick={() => setCategory((prev) => (prev === 'safety' ? 'all' : 'safety'))}
        />
      </div>

      <div className="stopped-controls">
        <div className="flagged-filters" role="tablist" aria-label="Stopped request category">
          {STOPPED_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={category === cat.id}
              className={`flagged-filter ${category === cat.id ? 'is-on' : ''}`}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label}
              <span className="flagged-count">{categoryCounts[cat.id] || 0}</span>
            </button>
          ))}
        </div>

        <div className="stopped-filter-inputs">
          <input
            type="search"
            className="text-input stopped-search"
            placeholder="Filter by person, #channel, or reason…"
            aria-label="Filter stopped requests"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {people.length > 0 && (
            <select
              className="text-input stopped-select"
              aria-label="Filter by person"
              value={personFilter}
              onChange={(e) => setPersonFilter(e.target.value)}
            >
              <option value="">All people</option>
              {people.map((p) => (
                <option key={p} value={p === 'Anonymous' ? 'anonymous' : p}>
                  {p}
                </option>
              ))}
            </select>
          )}
          {channels.length > 0 && (
            <select
              className="text-input stopped-select"
              aria-label="Filter by channel"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
            >
              <option value="">All channels</option>
              {channels.map((ch) => (
                <option key={ch} value={ch}>
                  #{ch}
                </option>
              ))}
            </select>
          )}
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      </div>

      {loading && allStopped.length === 0 ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="Loading stopped requests">
          <span className="skeleton" />
          <span className="skeleton" />
        </div>
      ) : shown.length === 0 ? (
        <EmptyState
          icon="shieldCheck"
          title={allStopped.length === 0 ? 'No stopped requests' : 'No stopped requests match these filters'}
          text={
            allStopped.length === 0
              ? 'No question or sign-in was blocked in the latest activity.'
              : 'Try clearing one of the filters above.'
          }
        >
          {hasFilters && (
            <Button variant="secondary" size="sm" onClick={clearFilters}>
              Show all stopped requests
            </Button>
          )}
        </EmptyState>
      ) : (
        <ul className="stopped-list">
          {shown.map((item, idx) => (
            <li key={item.key} className="flagged-card flagged-stop stopped-card" style={{ '--i': idx }}>
              <div className="flagged-head">
                <Avatar name={item.person || ''} tone="stop" />
                <div className="flagged-title">
                  <strong>{item.attemptedAction}</strong>
                  <span className="flagged-meta">
                    {item.target && <span className="flagged-where">{item.target}</span>}
                    <span>Stopped at: {item.stepLabel}</span>
                    <span>{formatTime(item.createdAt)}</span>
                  </span>
                </div>
                <div className="stopped-card-right">
                  <span className="chip-status chip-stop">{item.reasonCode || 'STOPPED'}</span>
                  {item.isGateway && <MiniSteps steps={item.group.steps} group={item.group} />}
                </div>
              </div>

              <div className="stopped-detail">
                <p className="stopped-reason-line">
                  <strong>Why it stopped:</strong> {item.reasonShort}
                  {item.reasonDetail ? ` — ${item.reasonDetail}` : ''}
                </p>
                {item.maskedText ? (
                  <div className="masked-block">
                    <span className="chip-status chip-neutral">Masked text</span>
                    <pre>
                      <MaskedText text={item.maskedText} />
                    </pre>
                  </div>
                ) : (
                  <p className="stopped-privacy-note">
                    <Icon name="lock" size={14} /> Question text is never stored when a request is
                    stopped before sanitization; only the requester, target channel/project, stopping
                    check, and reason are recorded.
                  </p>
                )}
              </div>

              <div className="flagged-foot">
                <span className={`chip-status ${item.aiCalled ? 'chip-warn' : 'chip-neutral'}`}>
                  {item.aiCalled ? 'AI called before stop' : 'AI was not called'}
                </span>
                {item.requestId && (
                  <span className="chip-status chip-neutral mono">Request {item.requestId}</span>
                )}
                {item.requestId && item.isGateway && onOpenRequest && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onOpenRequest(item.requestId)}
                  >
                    Inspect request →
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default StoppedRequestsTab;
