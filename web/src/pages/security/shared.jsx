import ErrorBox from '../../components/ErrorBox';
import SideNav from '../../components/SideNav';
import { VerdictCard } from '../../SecurityExplain';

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

/** Loading, "not connected yet" and error states for one admin resource. */
export function ResourceState({ resource, what, children }) {
  if (!resource || resource.status === 'loading' || resource.status === 'idle') {
    return (
      <div className="skeleton-stack" aria-busy="true" aria-label={`Loading ${what}`}>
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
