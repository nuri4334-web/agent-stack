import { Fragment } from 'react';
import Icon from './Icon';
import {
  GATEWAY_STEPS,
  KIND_GROUPS,
  STATUS_LEGEND,
  STEP_ICONS,
  buildAnswerJourney,
  buildRequestTimeline,
  buildSecurityChecks,
  describeMaskedKinds,
  explainError,
  explainReason,
  explainRequest,
  placeholderTitle,
  splitPlaceholders,
  stepFriendly,
  stepPlain,
  summarizeEvents,
} from './explain';
import { useCountUp } from './useMotion';

const TONE_ICONS = { ok: 'check', warn: 'alert', stop: 'x', neutral: 'shield', danger: 'x', warning: 'alert' };

/** Text with masked placeholders marked as chips. The text itself is never changed. */
export function MaskedText({ text }) {
  const parts = splitPlaceholders(text);
  if (parts.length === 0) return null;
  return parts.map((part, idx) =>
    part.kind ? (
      <span
        key={idx}
        className={`placeholder placeholder-${part.kind}`}
        title={placeholderTitle(part.kind)}
      >
        {part.text}
      </span>
    ) : (
      <Fragment key={idx}>{part.text}</Fragment>
    ),
  );
}

export function StatusDot({ tone }) {
  return <span className={`dot dot-${tone}`} aria-hidden="true" />;
}

/** Round icon in a tone color. */
export function ToneIcon({ tone, name, pulse = false }) {
  return (
    <span className={`tone-icon tone-icon-${tone} ${pulse ? 'tone-icon-pulse' : ''}`} aria-hidden="true">
      <Icon name={name || TONE_ICONS[tone] || 'shield'} size={20} />
    </span>
  );
}

/** Headline card: icon, one line, one sentence. */
export function VerdictCard({ tone, icon, title, text, className = '', role, pulse = false, children }) {
  return (
    <div className={`verdict verdict-${tone} ${className}`} role={role}>
      <ToneIcon tone={tone} name={icon} pulse={pulse} />
      <div className="verdict-body">
        <div className="verdict-title">{title}</div>
        {text && <p className="verdict-text">{text}</p>}
        {children}
      </div>
    </div>
  );
}

/** The seven safety steps of a chat answer; they light up one by one. */
export function SafetyJourney({ answerData }) {
  const items = buildAnswerJourney(answerData);
  if (items.length === 0) return null;
  const lastReached = items.reduce((last, item, idx) => (item.state === 'skipped' ? last : idx), 0);
  return (
    <ol
      className="journey"
      aria-label="Safety checks for this answer"
      key={answerData?.request_id}
      style={{ '--progress': lastReached / (items.length - 1) }}
    >
      {items.map((item, idx) => (
        <li
          key={item.step}
          className={`journey-step journey-${item.state}`}
          style={{ '--i': idx }}
          title={stepPlain(item.step)}
        >
          <span className="journey-icon">
            <Icon name={STEP_ICONS[item.step]} size={18} />
          </span>
          <span className="journey-label">{item.label}</span>
          {item.note && <span className="journey-tag">{item.note}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Waiting state: the same seven steps with a moving highlight. */
export function SafetyJourneyWaiting() {
  return (
    <div className="journey-waiting" role="status">
      <ol className="journey journey-running" aria-hidden="true">
        {GATEWAY_STEPS.map((step, idx) => (
          <li key={step} className="journey-step" style={{ '--i': idx }}>
            <span className="journey-icon">
              <Icon name={STEP_ICONS[step]} size={18} />
            </span>
            <span className="journey-label">{stepFriendly(step)}</span>
          </li>
        ))}
      </ol>
      <p className="waiting-text">
        Typing… <span>your question is going through 7 safety checks first.</span>
      </p>
    </div>
  );
}

/** What each check did, in plain words. */
export function SecurityChecklist({ answerData }) {
  const checks = buildSecurityChecks(answerData);
  if (checks.length === 0) return null;
  return (
    <ul className="checklist" data-testid="security-checklist">
      {checks.map((check, idx) => (
        <li key={check.id} className={`check-row check-${check.tone}`} style={{ '--i': idx }}>
          <StatusDot tone={check.tone} />
          <span className="check-label">{check.label}</span>
          <span className="check-text">{check.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Error card: plain title, the server message, what to do. */
export function ErrorExplanation({ code, message, tone = 'danger', children }) {
  const info = explainError(code);
  const cardTone = tone === 'neutral' ? 'neutral' : 'stop';
  return (
    <div className={`verdict verdict-${cardTone}`} role="alert" data-error-code={code || ''}>
      <ToneIcon tone={cardTone} name={cardTone === 'neutral' ? 'lock' : 'alert'} />
      <div className="verdict-body">
        <div className="verdict-title">{info.title}</div>
        <p className="verdict-text">{info.detail}</p>
        {message && <div className="verdict-server">Server message: {message}</div>}
        {children}
      </div>
    </div>
  );
}

/** How every question is protected, for everyone. */
export function HowItWorks() {
  return (
    <section className="how-it-works" aria-labelledby="how-title">
      <h3 id="how-title">How your question is protected</h3>
      <p className="section-note">
        Before the AI sees anything, your question goes through seven checks. If one stops it,
        the rest never run.
      </p>
      <ol className="how-grid">
        {GATEWAY_STEPS.map((step, idx) => (
          <li key={step} className="how-card" style={{ '--i': idx }}>
            <span className="how-index">{idx + 1}</span>
            <span className="how-icon">
              <Icon name={STEP_ICONS[step]} size={20} />
            </span>
            <span className="how-label">{stepFriendly(step)}</span>
            <span className="how-text">{stepPlain(step)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Short reason note under a reason code cell. */
export function ReasonNote({ code, decision }) {
  const reason = explainReason(code, decision);
  if (!reason) return null;
  return (
    <span className="cell-note" title={reason.detail}>
      {reason.short}
    </span>
  );
}

/** Masked kinds as labeled chips (kind and count only). */
export function KindChips({ maskedKinds }) {
  const rows = describeMaskedKinds(maskedKinds);
  if (rows.length === 0) return null;
  return (
    <span className="kind-chips">
      {rows.map((row) => (
        <span
          key={row.kind}
          className={`chip chip-${row.group}`}
          title={`${KIND_GROUPS[row.group].label}: ${KIND_GROUPS[row.group].detail}`}
        >
          {row.count} × {row.label}
        </span>
      ))}
    </span>
  );
}

const TIMELINE_STATE_TEXT = {
  passed: 'passed',
  stopped: 'stopped',
  not_run: 'did not run',
  missing: 'no record',
};

/** The seven gateway steps of one request (admin). */
export function RequestTimeline({ steps }) {
  const timeline = buildRequestTimeline(steps);
  if (timeline.length === 0) return null;
  return (
    <ol className="timeline" aria-label="Steps of the request">
      {timeline.map((item, idx) => (
        <li
          key={item.step}
          className={`timeline-step timeline-${item.state}`}
          style={{ '--i': idx }}
          title={stepPlain(item.step)}
        >
          <span className="timeline-icon">
            <Icon
              name={item.state === 'stopped' ? 'x' : item.state === 'passed' ? 'check' : STEP_ICONS[item.step]}
              size={14}
            />
          </span>
          <span className="timeline-label">{stepFriendly(item.step)}</span>
          <span className="timeline-state">{TIMELINE_STATE_TEXT[item.state]}</span>
        </li>
      ))}
    </ol>
  );
}

/** Seven small dots: the shape of one request at a glance. */
export function MiniSteps({ steps }) {
  const timeline = buildRequestTimeline(steps);
  if (timeline.length === 0) return null;
  return (
    <span className="mini-steps" aria-hidden="true">
      {timeline.map((item) => (
        <span key={item.step} className={`mini-step mini-${item.state}`} />
      ))}
    </span>
  );
}

/** Full explanation of one request group: steps, sentences and masked kinds. */
export function RequestExplanation({ group, children }) {
  const sentences = explainRequest(group);
  return (
    <div className="request-explanation" data-testid="request-explanation">
      <RequestTimeline steps={group?.steps} />
      <div className="explain-sentences">
        {sentences.map((sentence, idx) => (
          <p key={idx}>{sentence}</p>
        ))}
      </div>
      <KindChips maskedKinds={group?.masked_kinds} />
      {children}
    </div>
  );
}

export function StatTile({ label, value, note, tone = 'neutral', icon, index = 0, format }) {
  const shown = useCountUp(value);
  const active = value > 0 && tone !== 'neutral';
  return (
    <div className={`tile ${active ? `tile-${tone}` : ''}`} style={{ '--i': index }}>
      <span className="tile-top">
        {icon && <Icon name={icon} size={18} />}
        <span className="tile-label">{label}</span>
      </span>
      <span className="tile-value">{format ? format(shown) : shown}</span>
      {note && <span className="tile-note">{note}</span>}
    </div>
  );
}

const SUMMARY_TILES = [
  { key: 'requests', label: 'Questions asked', note: 'in the latest activity', tone: 'neutral', icon: 'chat' },
  { key: 'stoppedRequests', label: 'Stopped', note: 'blocked at a safety check', tone: 'stop', icon: 'x' },
  { key: 'alarms', label: 'Secrets in questions', note: 'hidden before the AI', tone: 'stop', icon: 'alert' },
  { key: 'masked', label: 'Values hidden', note: 'keys, personal data, names', tone: 'neutral', icon: 'eyeOff' },
  { key: 'suspicious', label: 'Messages removed', note: 'had hidden instructions', tone: 'warn', icon: 'shield' },
  { key: 'blocked', label: 'Links removed', note: 'taken out of answers', tone: 'warn', icon: 'link' },
  { key: 'failedLogins', label: 'Failed sign-ins', note: 'wrong password or locked', tone: 'stop', icon: 'lock' },
];

/** Summary tiles at the top of the panel (counted from the loaded events). */
export function EventsSummary({ events }) {
  const summary = summarizeEvents(events);
  return (
    <div className="summary-grid" data-testid="events-summary">
      {SUMMARY_TILES.map((tile, idx) => (
        <StatTile
          key={tile.key}
          label={tile.label}
          value={summary[tile.key]}
          note={tile.note}
          tone={tile.tone}
          icon={tile.icon}
          index={idx}
        />
      ))}
    </div>
  );
}

/** One line that maps each color to its meaning. */
export function StatusLegend() {
  return (
    <ul className="legend" aria-label="What the colors mean">
      {STATUS_LEGEND.map((item) => (
        <li key={item.tone}>
          <StatusDot tone={item.tone} />
          <strong>{item.label}</strong>
          <span>{item.text}</span>
        </li>
      ))}
    </ul>
  );
}
