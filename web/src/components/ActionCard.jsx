import { useRef, useState } from 'react';
import { approveAction, cancelAction, getActions } from '../api';
import Icon from '../Icon';
import Button from './Button';
import {
  ACTION_EXPIRED_MESSAGE,
  ACTION_TARGET_FAILED_MESSAGE,
  ACTION_WORKING_LABEL,
  approveButtonLabel,
  defaultActionTitle,
  explainActionFailure,
  explainActionWarning,
  formatActionApproveError,
  formatActionDoneSummary,
  isActionExpired,
  isSafeHttpUrl,
} from '../actions';

/**
 * Approval card for proposed actions (`jira_task`, `slack_dm`, `slack_post`, `github_pr`).
 * Shared by Chat (`variant="chat"`) and the assistant panel (`variant="assistant"`).
 *
 * Security invariants (S6-K12, K1, K3):
 * - All field values and diffs are rendered strictly as plain text (never HTML, never auto-linked).
 * - The only link ever rendered is a validated `http(s)` `result.url` returned by the server after approval.
 */
export function ActionCard({
  action,
  onApprove,
  onCancel,
  variant = 'chat',
  onSessionLost,
  now,
}) {
  const inFlightRef = useRef(false);
  const submittedIdentityRef = useRef(null);

  const kind = typeof action?.kind === 'string' ? action.kind : '';
  const title =
    typeof action?.title === 'string' && action.title.trim()
      ? action.title
      : defaultActionTitle(kind);
  const actionIdentity = `${action?.id || ''}:${action?.created_at || ''}:${title}`;

  const [localState, setLocalState] = useState({
    identity: actionIdentity,
    phase: 'idle',
    result: null,
    errorMessage: '',
    errorDetail: '',
  });

  if (!action || typeof action !== 'object') {
    return null;
  }

  const activeLocal =
    localState.identity === actionIdentity
      ? localState
      : {
          identity: actionIdentity,
          phase: 'idle',
          result: null,
          errorMessage: '',
          errorDetail: '',
        };

  const resolvedVariant = variant === 'assistant' ? 'assistant' : 'chat';
  const fields = Array.isArray(action.fields)
    ? action.fields.filter((f) => f && typeof f === 'object')
    : [];
  const diff = action.diff && typeof action.diff === 'object' ? action.diff : null;
  const warnings = Array.isArray(action.warnings)
    ? action.warnings.filter((w) => typeof w === 'string' && w.trim())
    : [];
  const canApprove = action.can_approve !== false;

  const expiredFromProp = isActionExpired(action, now);
  const isWorking = activeLocal.phase === 'working';
  const isDone = activeLocal.phase === 'done' || action.status === 'done';
  const isError = activeLocal.phase === 'error' || action.status === 'failed';
  const isCancelled = activeLocal.phase === 'cancelled' || action.status === 'cancelled';
  const isDismissed = activeLocal.phase === 'dismissed' || action.status === 'dismissed';
  const isSnoozed = activeLocal.phase === 'snoozed';
  const isDecidedCancel = !isDone && !isError && (isCancelled || isDismissed || isSnoozed);
  const isExpired =
    !isDone && !isError && !isDecidedCancel && (activeLocal.phase === 'expired' || expiredFromProp);

  const doneResult =
    activeLocal.result ||
    (action.result && typeof action.result === 'object' ? action.result : null);
  const doneRef = typeof doneResult?.ref === 'string' ? doneResult.ref : '';
  const safeResultUrl = isSafeHttpUrl(doneResult?.url) ? doneResult.url.trim() : null;

  const handleApprove = async () => {
    if (
      !canApprove ||
      isActionExpired(action, now) ||
      inFlightRef.current ||
      submittedIdentityRef.current === actionIdentity
    ) {
      return;
    }

    inFlightRef.current = true;
    submittedIdentityRef.current = actionIdentity;
    setLocalState({
      identity: actionIdentity,
      phase: 'working',
      result: null,
      errorMessage: '',
      errorDetail: '',
    });

    try {
      const response =
        typeof onApprove === 'function'
          ? await onApprove(action)
          : await approveAction(action.id);
      const updated =
        response &&
        typeof response === 'object' &&
        response.action &&
        typeof response.action === 'object'
          ? response.action
          : response;
      const nextResult =
        updated &&
        typeof updated === 'object' &&
        updated.result &&
        typeof updated.result === 'object'
          ? updated.result
          : updated && typeof updated === 'object' && ('ref' in updated || 'url' in updated)
            ? updated
            : null;

      setLocalState({
        identity: actionIdentity,
        phase: 'done',
        result: nextResult,
        errorMessage: '',
        errorDetail: '',
      });
    } catch (err) {
      if (err?.status === 401) {
        submittedIdentityRef.current = null;
        onSessionLost?.();
        return;
      }
      const formatted = formatActionApproveError(err);
      setLocalState({
        identity: actionIdentity,
        phase: formatted.expired ? 'expired' : 'error',
        result: null,
        errorMessage: formatted.message,
        errorDetail: formatted.detail,
      });
      if (err?.code === 'TARGET_ERROR') showFailureReason(actionIdentity, action.id);
    } finally {
      inFlightRef.current = false;
    }
  };

  // The approve answer is a generic TARGET_ERROR; why it failed is stored with the person's own closed action.
  const showFailureReason = async (identity, actionId) => {
    try {
      const list = await getActions('all');
      const stored = list.find((item) => item?.id === actionId);
      const reason = explainActionFailure(stored?.error_code);
      if (reason) {
        setLocalState((current) =>
          current.identity === identity && current.phase === 'error'
            ? { ...current, errorDetail: reason }
            : current,
        );
      }
    } catch {
      // The generic sentence stays.
    }
  };

  const handleCancel = async (reason = 'cancel') => {
    if (
      isActionExpired(action, now) ||
      inFlightRef.current ||
      submittedIdentityRef.current === actionIdentity
    ) {
      return;
    }

    inFlightRef.current = true;
    submittedIdentityRef.current = actionIdentity;
    const nextPhase =
      reason === 'not_now' ? 'snoozed' : reason === 'dismiss' ? 'dismissed' : 'cancelled';

    try {
      if (typeof onCancel === 'function') {
        await onCancel(reason);
      } else if (action.id) {
        await cancelAction(action.id, reason);
      }
      setLocalState({
        identity: actionIdentity,
        phase: nextPhase,
        result: null,
        errorMessage: '',
        errorDetail: '',
      });
    } catch (err) {
      if (err?.status === 401) {
        submittedIdentityRef.current = null;
        onSessionLost?.();
        return;
      }
      const formatted = formatActionApproveError(err);
      setLocalState({
        identity: actionIdentity,
        phase: formatted.expired ? 'expired' : 'error',
        result: null,
        errorMessage: formatted.message,
        errorDetail: formatted.detail,
      });
    } finally {
      inFlightRef.current = false;
    }
  };

  // A failed action that came from the list already carries its error code.
  const errorDetail =
    activeLocal.errorDetail || (action.status === 'failed' ? explainActionFailure(action.error_code) : '');

  const showButtonRow = !isDone && !isError && !isDecidedCancel;
  const showCancelControls =
    canApprove ||
    Boolean(action.id) ||
    typeof onCancel === 'function' ||
    resolvedVariant === 'assistant';
  const buttonsDisabled = isWorking || isExpired;

  return (
    <section
      className={`action-card action-card-${resolvedVariant}`}
      data-testid="action-card"
      data-action-kind={kind || undefined}
      data-variant={resolvedVariant}
      aria-label={title}
    >
      <header className="action-card-head">
        <span className="action-card-icon" aria-hidden="true">
          <Icon name={kind === 'slack_dm' || kind === 'slack_post' ? 'chat' : 'shieldCheck'} size={20} />
        </span>
        <div className="action-card-title-wrap">
          <h3 className="action-card-title">{title}</h3>
        </div>
      </header>

      {fields.length > 0 && (
        <dl className="action-card-fields" data-testid="action-card-fields">
          {fields.map((field, idx) => {
            const fieldLabel = String(field.label ?? '');
            const fieldValue = String(field.value ?? '');
            return (
              <div key={`${fieldLabel}-${idx}`} className="action-field-row">
                <dt className="action-field-label">{fieldLabel}</dt>
                <dd className="action-field-value">{fieldValue}</dd>
              </div>
            );
          })}
        </dl>
      )}

      {diff && (
        <div className="action-diff" data-testid="action-diff">
          {typeof diff.path === 'string' && diff.path && (
            <div className="action-diff-path mono" data-testid="action-diff-path">
              {diff.path}
            </div>
          )}
          <div className="action-diff-grid">
            <div className="action-diff-pane action-diff-old" data-testid="action-diff-old">
              <div className="action-diff-heading">Old</div>
              <pre className="action-diff-code">{String(diff.old ?? '')}</pre>
            </div>
            <div className="action-diff-pane action-diff-new" data-testid="action-diff-new">
              <div className="action-diff-heading">New</div>
              <pre className="action-diff-code">{String(diff.new ?? '')}</pre>
            </div>
          </div>
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="action-card-warnings" role="status" data-testid="action-card-warnings">
          {warnings.map((code, idx) => (
            <li key={`${code}-${idx}`} className="action-warning-item" data-warning-code={code}>
              <Icon name="alert" size={16} />
              <span>{explainActionWarning(code)}</span>
            </li>
          ))}
        </ul>
      )}

      {isExpired && (
        <div
          className="action-card-expired"
          role={activeLocal.phase === 'expired' ? 'alert' : 'status'}
          data-testid="action-card-expired"
        >
          <Icon name="clock" size={16} />
          <span>{ACTION_EXPIRED_MESSAGE}</span>
        </div>
      )}

      {isDone && (
        <div className="action-card-result" role="status" data-testid="action-card-result">
          <Icon name="check" size={18} />
          <span className="action-result-summary">{formatActionDoneSummary(kind, doneRef)}</span>
          {safeResultUrl && (
            <a
              href={safeResultUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="action-result-link"
              data-testid="action-result-link"
            >
              {doneRef && !kind.startsWith('slack_') ? `Open ${doneRef}` : 'Open link'}
            </a>
          )}
        </div>
      )}

      {isError && (
        <div className="action-card-error" role="alert" data-testid="action-card-error">
          <Icon name="alert" size={18} />
          <div className="action-error-body">
            <p className="action-error-text">
              {activeLocal.errorMessage || ACTION_TARGET_FAILED_MESSAGE}
            </p>
            {errorDetail && <p className="action-error-detail">{errorDetail}</p>}
          </div>
        </div>
      )}

      {isDecidedCancel && (
        <div className="action-card-closed" role="status" data-testid="action-card-closed">
          <span>
            {isSnoozed ? 'Saved for later.' : isDismissed ? 'Dismissed.' : 'Cancelled.'}
          </span>
        </div>
      )}

      {showButtonRow && (canApprove || showCancelControls) && (
        <div className="action-card-buttons" data-testid="action-card-buttons">
          {canApprove && (
            <Button
              variant="primary"
              disabled={buttonsDisabled}
              aria-busy={isWorking || undefined}
              data-testid="action-approve-btn"
              onClick={handleApprove}
            >
              {isWorking ? ACTION_WORKING_LABEL : approveButtonLabel(kind)}
            </Button>
          )}
          {showCancelControls && (
            <>
              <Button
                variant="secondary"
                disabled={buttonsDisabled}
                data-testid="action-cancel-btn"
                onClick={() => handleCancel('cancel')}
              >
                Cancel
              </Button>
              {resolvedVariant === 'assistant' && (
                <>
                  <Button
                    variant="ghost"
                    disabled={buttonsDisabled}
                    data-testid="action-not-now-btn"
                    onClick={() => handleCancel('not_now')}
                  >
                    Not now
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={buttonsDisabled}
                    data-testid="action-dismiss-btn"
                    onClick={() => handleCancel('dismiss')}
                  >
                    Dismiss
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

export default ActionCard;
