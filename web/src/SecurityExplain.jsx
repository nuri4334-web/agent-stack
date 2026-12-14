import { Fragment, useState } from 'react';
import Icon from './Icon';
import Banner from './components/Banner';
import ErrorBox from './components/ErrorBox';
import StatTile from './components/StatTile';
import StepTrack from './components/StepTrack';
import {
  GATEWAY_STEPS,
  KIND_GROUPS,
  STATUS_LEGEND,
  STEP_ICONS,
  buildRequestTimeline,
  buildSecurityChecks,
  describeMaskedKinds,
  describeMiniStepsStatus,
  explainReason,
  explainRequest,
  placeholderTitle,
  splitPlaceholders,
  stepFriendly,
  stepPlain,
  summarizeEvents,
  unescapeSlackText,
} from './explain';

const TONE_ICONS = {
  ok: 'check',
  warn: 'alert',
  stop: 'x',
  neutral: 'shield',
  danger: 'x',
  warning: 'alert',
};

export { StatTile };

/** Text with masked placeholders marked as chips and Slack's three escapes (&amp;, &lt;, &gt;) shown as plain characters. */
export function MaskedText({ text }) {
  const parts = splitPlaceholders(unescapeSlackText(text));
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
    <Banner
      tone={tone || 'neutral'}
      icon={icon}
      title={title}
      text={text}
      className={className}
      role={role}
      pulse={pulse}
    >
      {children}
    </Banner>
  );
}

/** The seven safety steps of a chat answer; they light up one by one. */
export function SafetyJourney({ answerData }) {
  if (!answerData) return null;
  return <StepTrack answerData={answerData} variant="journey" />;
}

/** Waiting state: the seven steps advancing sequentially up to Asking the AI. */
export function SafetyJourneyWaiting(props) {
  return <StepTrack waiting {...props} />;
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
  return (
    <ErrorBox code={code} message={message} tone={tone}>
      {children}
    </ErrorBox>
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

/** The seven gateway steps of one request (admin). */
export function RequestTimeline({ steps }) {
  const timeline = buildRequestTimeline(steps);
  if (timeline.length === 0) return null;
  return <StepTrack steps={timeline} variant="timeline" />;
}

/** Seven small dots: the shape of one request at a glance, with a hover status report tooltip. */
export function MiniSteps({ steps, group }) {
  const [hovered, setHovered] = useState(false);
  const [hoveredStep, setHoveredStep] = useState(null);
  const report = describeMiniStepsStatus(group || steps);
  if (!report || report.steps.length === 0) return null;

  const activeStep = hoveredStep
    ? report.steps.find((item) => item.step === hoveredStep) || null
    : null;

  return (
    <span
      className={`mini-steps-wrap ${hovered ? 'is-hovered' : ''}`}
      data-testid="mini-steps"
      title={report.summary}
      aria-label={report.summary}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        setHoveredStep(null);
      }}
    >
      <span className="mini-steps" aria-hidden="true">
        {report.steps.map((item) => (
          <span
            key={item.step}
            className={`mini-step mini-${item.visualState} ${hoveredStep === item.step ? 'is-focused' : ''}`}
            onPointerEnter={() => setHoveredStep(item.step)}
            onPointerLeave={() => setHoveredStep(null)}
          />
        ))}
      </span>
      <span
        className={`mini-steps-tooltip mini-steps-tooltip-${report.tone}`}
        role="tooltip"
        data-testid="mini-steps-tooltip"
      >
        <span className="mini-tip-head">
          <span className={`dot dot-${report.tone === 'stop' ? 'danger' : report.tone === 'warn' ? 'warning' : 'success'}`} aria-hidden="true" />
          <strong>{activeStep ? `${activeStep.label}: ${activeStep.detail}` : report.headline}</strong>
        </span>
        <span className="mini-tip-body">{report.summary}</span>
        <span className="mini-tip-list">
          {report.steps.map((item) => (
            <span
              key={item.step}
              className={`mini-tip-step mini-tip-step-${item.visualState} ${hoveredStep === item.step ? 'is-current' : ''}`}
            >
              <span className={`mini-step mini-${item.visualState}`} aria-hidden="true" />
              <span>{item.label}</span>
            </span>
          ))}
        </span>
      </span>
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
