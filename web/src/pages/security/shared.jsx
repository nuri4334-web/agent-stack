import ErrorBox from '../../components/ErrorBox';
import SideNav from '../../components/SideNav';
import Button from '../../components/Button';
import { VerdictCard } from '../../SecurityExplain';

import { LOADING_TEXT, LOAD_ERROR_TEXT, TRY_AGAIN_LABEL } from '../../uiTexts';

export { LOADING_TEXT, LOAD_ERROR_TEXT, TRY_AGAIN_LABEL };

export function AdminSidebar({ active, onChange, counts = {}, onRefresh, refreshing }) {
  return (
    <SideNav
      active={active}
      onChange={onChange}
      counts={counts}
      onRefresh={onRefresh}
      refreshing={refreshing}
    />
  );
}

/**
 * Loading, "not connected yet" and error states for one admin resource.
 * With `onRetry` (S6-07) the load error is one plain sentence with a Try again button (`data-testid={retryTestId}`),
 * never an error code; the loading state also shows the text "Loading…".
 */
export function ResourceState({ resource, what, children, onRetry, retryTestId }) {
  if (!resource || resource.status === 'loading' || resource.status === 'idle') {
    return (
      <div className="skeleton-stack" aria-busy="true" aria-label={`Loading ${what}`}>
        {onRetry && (
          <p className="mini-muted" data-testid="loading-text">
            {LOADING_TEXT}
          </p>
        )}
        <span className="skeleton" />
        <span className="skeleton" />
        <span className="skeleton skeleton-short" />
      </div>
    );
  }
  if (resource.status === 'unavailable') {
    return (
      <VerdictCard
        tone="neutral"
        icon="chip"
        title={`${what[0].toUpperCase()}${what.slice(1)} is not connected yet`}
        text="The screen is ready, but the server does not share this information yet."
      />
    );
  }
  if (resource.status === 'error' && onRetry) {
    return (
      <div className="load-error" role="alert" data-testid="load-error">
        <p className="load-error-text">{LOAD_ERROR_TEXT}</p>
        <Button variant="secondary" size="sm" icon="refresh" data-testid={retryTestId} onClick={() => onRetry()}>
          {TRY_AGAIN_LABEL}
        </Button>
      </div>
    );
  }
  if (resource.status === 'error') {
    return (
      <ErrorBox
        code={resource.error?.code || 'SERVER_ERROR'}
        title={`Could not load ${what}`}
        message={resource.error?.message || 'Try again with Refresh.'}
      />
    );
  }
  return children(resource.data);
}

export function PageHead({ title, lead, children }) {
  return (
    <header className="page-head">
      <div>
        <h2>{title}</h2>
        {lead && <p className="page-lead">{lead}</p>}
      </div>
      {children}
    </header>
  );
}
