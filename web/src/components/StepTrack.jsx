import { useEffect, useState } from 'react';
import Icon from '../Icon';
import {
  GATEWAY_STEPS,
  STEP_ICONS,
  buildRequestTimeline,
  stepFriendly,
  stepPlain,
} from '../explain';
import {
  WAITING_STEP_STAGES,
  clampWaitingStepIndex,
  getWaitingStepMessage,
  getWaitingStepState,
  stepsFromResponse,
} from '../steps';

const STATE_LABELS = {
  passed: 'passed',
  done: 'passed',
  stopped: 'stopped',
  alert: 'warning',
  warning: 'warning',
  warn: 'warning',
  note: 'warning',
  ended: 'ended',
  not_run: 'did not run',
  skipped: 'did not run',
  missing: 'no record',
};

function normalizeJourneyState(state) {
  if (state === 'passed' || state === 'done') return 'done';
  if (state === 'stopped') return 'stopped';
  if (state === 'alert') return 'alert';
  if (state === 'warning' || state === 'warn' || state === 'note') return 'note';
  if (state === 'ended') return 'ended';
  return 'skipped';
}

function normalizeTimelineState(state) {
  if (state === 'passed' || state === 'done') return 'passed';
  if (state === 'stopped' || state === 'alert') return 'stopped';
  if (state === 'warning' || state === 'warn' || state === 'note') return 'warning';
  if (state === 'missing') return 'missing';
  return 'not_run';
}

function resolveItems({ steps, answerData, error }) {
  if (answerData || error) {
    return stepsFromResponse(answerData, error);
  }
  if (Array.isArray(steps) && steps.length > 0) {
    const looksLikeAuditEvents = steps.some((s) => s && typeof s.decision === 'string');
    if (looksLikeAuditEvents) {
      return buildRequestTimeline(steps).map((item) => ({
        step: item.step,
        label: stepFriendly(item.step),
        state: item.state,
        note: '',
      }));
    }
    return steps.map((item, idx) => {
      const stepKey = item?.step || GATEWAY_STEPS[idx] || `step_${idx}`;
      return {
        step: stepKey,
        label: item?.label || stepFriendly(stepKey),
        state: item?.state || 'not_run',
        note: item?.note || '',
      };
    });
  }
  return GATEWAY_STEPS.map((step) => ({
    step,
    label: stepFriendly(step),
    state: 'not_run',
    note: '',
  }));
}

function WaitingTrack({ activeStepIndex, className = '' }) {
  const [autoIndex, setAutoIndex] = useState(0);
  const isControlled = activeStepIndex !== undefined;

  useEffect(() => {
    if (isControlled) return undefined;
    const timers = [];
    WAITING_STEP_STAGES.forEach((stage, idx) => {
      if (stage.delayMs > 0) {
        timers.push(
          setTimeout(() => {
            setAutoIndex(idx);
          }, stage.delayMs),
        );
      }
    });
    return () => {
      timers.forEach((id) => clearTimeout(id));
    };
  }, [isControlled]);

  const clampedActive = clampWaitingStepIndex(isControlled ? activeStepIndex : autoIndex);

  return (
    <div className={['journey-waiting', className].filter(Boolean).join(' ')} role="status">
      <ol
        className="journey journey-running"
        style={{ '--progress': clampedActive / 6 }}
        aria-hidden="true"
      >
        {GATEWAY_STEPS.map((step, idx) => {
          const state = getWaitingStepState(idx, clampedActive);
          return (
            <li
              key={step}
              className={`journey-step journey-waiting-${state}`}
              data-state={state}
              aria-current={state === 'active' ? 'step' : undefined}
              style={{ '--i': idx }}
            >
              <span className="journey-icon">
                <Icon name={STEP_ICONS[step]} size={18} />
              </span>
              <span className="journey-label">{stepFriendly(step)}</span>
            </li>
          );
        })}
      </ol>
      <p className="waiting-text">
        Step {clampedActive + 1} of {GATEWAY_STEPS.length} · {stepFriendly(GATEWAY_STEPS[clampedActive])}{' '}
        <span>{getWaitingStepMessage(clampedActive)}</span>
      </p>
    </div>
  );
}

/** Seven-step gateway track: passed, stopped, warning, or did not run (plus waiting state). */
export function StepTrack({
  steps,
  answerData,
  error = null,
  waiting = false,
  activeStepIndex,
  variant = 'journey',
  ariaLabel,
  className = '',
}) {
  if (waiting) {
    return <WaitingTrack activeStepIndex={activeStepIndex} className={className} />;
  }

  const items = resolveItems({ steps, answerData, error });
  if (items.length === 0) return null;

  if (variant === 'timeline') {
    return (
      <ol
        className={['timeline', className].filter(Boolean).join(' ')}
        aria-label={ariaLabel || 'Steps of the request'}
      >
        {items.map((item, idx) => {
          const state = normalizeTimelineState(item.state);
          const iconName =
            state === 'stopped'
              ? 'x'
              : state === 'warning'
                ? 'alert'
                : state === 'passed'
                  ? 'check'
                  : STEP_ICONS[item.step] || 'shield';
          return (
            <li
              key={item.step}
              className={`timeline-step timeline-${state}`}
              data-state={state}
              style={{ '--i': idx }}
              title={stepPlain(item.step)}
            >
              <span className="timeline-icon" aria-hidden="true">
                <Icon name={iconName} size={14} />
              </span>
              <span className="timeline-label">{item.label || stepFriendly(item.step)}</span>
              <span className="timeline-state">{item.note || STATE_LABELS[state] || state}</span>
            </li>
          );
        })}
      </ol>
    );
  }

  const lastReached = items.reduce(
    (last, item, idx) => (normalizeJourneyState(item.state) === 'skipped' ? last : idx),
    0,
  );
  const denominator = Math.max(1, items.length - 1);

  return (
    <ol
      className={['journey', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel || 'Safety checks for this answer'}
      key={answerData?.request_id}
      style={{ '--progress': lastReached / denominator }}
    >
      {items.map((item, idx) => {
        const state = normalizeJourneyState(item.state);
        const statusText = STATE_LABELS[item.state] || STATE_LABELS[state] || state;
        return (
          <li
            key={item.step}
            className={`journey-step journey-${state}`}
            data-state={state}
            style={{ '--i': idx }}
            title={stepPlain(item.step)}
          >
            <span className="journey-icon" aria-hidden="true">
              <Icon name={STEP_ICONS[item.step] || 'shield'} size={18} />
            </span>
            <span className="journey-label">{item.label}</span>
            {item.note ? (
              <span className="journey-tag">{item.note}</span>
            ) : (
              <span className="sr-only">{statusText}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export default StepTrack;
