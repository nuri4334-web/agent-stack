import Icon from '../../Icon';
import Avatar from '../../components/Avatar';
import EmptyState from '../../components/EmptyState';
import {
  CHANNEL_STATUS_INFO,
  channelStatusInfo,
  formatNumber,
  safeAllowedMemberNames,
} from '../../explain';
import { VerdictCard } from '../../SecurityExplain';
import { PageHead, ResourceState } from './shared';

function BlockedSummaryCard({ count, singular, plural }) {
  if (!count || count <= 0) return null;
  const label = count === 1 ? singular : plural;
  return (
    <div className="blocked-summary-card" role="status">
      <span className="blocked-summary-icon" aria-hidden="true">
        <Icon name="lock" size={20} />
      </span>
      <div className="blocked-summary-body">
        <strong>
          {count} blocked {label} · never read
        </strong>
        <span>
          Blocked {plural} are closed to everyone, including admins and members. Their names and
          members are never listed here.
        </span>
      </div>
    </div>
  );
}

function MemberAvatarsAndList({ names }) {
  if (!Array.isArray(names) || names.length === 0) {
    return <p className="channel-members">No members synced</p>;
  }
  return (
    <>
      <div className="avatar-row" aria-label="Members">
        {names.slice(0, 6).map((name) => (
          <Avatar key={name} name={name} size="sm" />
        ))}
        {names.length > 6 && <Avatar initials={`+${names.length - 6}`} size="sm" tone="more" />}
      </div>
      <p className="channel-members">{names.join(', ')}</p>
    </>
  );
}

function normalizeSources(raw) {
  if (Array.isArray(raw)) {
    return {
      slack: { channels: raw, blocked_count: 0, last_sync: null },
      jira: { configured: false, projects: [], blocked_count: 0, last_sync: null },
    };
  }
  return {
    slack: {
      channels: Array.isArray(raw?.slack?.channels) ? raw.slack.channels : [],
      blocked_count: Number(raw?.slack?.blocked_count) || 0,
      last_sync: raw?.slack?.last_sync || null,
    },
    jira: {
      configured: raw?.jira?.configured !== false,
      projects: Array.isArray(raw?.jira?.projects) ? raw.jira.projects : [],
      blocked_count: Number(raw?.jira?.blocked_count) || 0,
      last_sync: raw?.jira?.last_sync || null,
    },
  };
}

export function ChannelsTab({ sources, resource }) {
  const res = sources || resource;
  return (
    <div className="tab-panel">
      <PageHead
        title="Channels & projects"
        lead="Which Slack channels and Jira projects the assistant may read, and who has access to the open ones."
      />
      <ul className="status-explainer">
        {Object.entries(CHANNEL_STATUS_INFO).map(([status, info]) => (
          <li key={status}>
            <span className={`chip-status chip-${info.tone}`}>{info.label}</span> {info.text}
          </li>
        ))}
      </ul>
      <ResourceState resource={res} what="channels and projects">
        {(raw) => {
          const { slack, jira } = normalizeSources(raw);

          // Security (K7): blocked channels are never listed by name; excluded & blocked never expose member names.
          const blockedSlackCount = Math.max(
            slack.blocked_count,
            slack.channels.filter((ch) => ch?.status === 'blocked').length,
          );
          const visibleChannels = slack.channels.filter((ch) => ch && ch.status !== 'blocked');

          const blockedJiraCount = Math.max(
            jira.blocked_count,
            jira.projects.filter((p) => p?.status === 'blocked').length,
          );
          const visibleProjects = jira.projects.filter((p) => p && p.status !== 'blocked');

          return (
            <>
              <section className="panel source-section">
                <div className="section-head">
                  <h3>Slack channels</h3>
                  <span className="muted small">
                    {visibleChannels.length} {visibleChannels.length === 1 ? 'channel' : 'channels'}
                  </span>
                </div>
                <BlockedSummaryCard count={blockedSlackCount} singular="channel" plural="channels" />
                {visibleChannels.length === 0 ? (
                  <EmptyState icon="slack" text="No Slack channels synced yet." />
                ) : (
                  <ul className="channel-grid">
                    {visibleChannels.map((channel, idx) => {
                      const info = channelStatusInfo(channel.status);
                      const isAllowed = channel.status === 'allowed';
                      const isPrivate = Boolean(channel.private ?? channel.is_private);
                      // K7: member names ONLY when status === 'allowed'.
                      const memberNames = safeAllowedMemberNames(channel);
                      const memberCount = isAllowed
                        ? typeof channel.members === 'number'
                          ? channel.members
                          : memberNames.length
                        : null;
                      const messageCount =
                        typeof channel.messages === 'number' ? channel.messages : null;
                      return (
                        <li
                          key={channel.name}
                          className={`channel-card channel-${info.tone}`}
                          style={{ '--i': idx }}
                        >
                          <div className="channel-top">
                            <span className="channel-name">
                              <Icon name={isPrivate ? 'lock' : 'hash'} size={18} />
                              {channel.name}
                            </span>
                            <span className={`chip-status chip-${info.tone}`}>{info.label}</span>
                          </div>
                          <p className="channel-meta">
                            {isPrivate ? 'Private channel' : 'Public channel'}
                            {isAllowed && memberCount !== null
                              ? ` · ${memberCount} ${memberCount === 1 ? 'member' : 'members'}`
                              : ''}
                            {isAllowed && messageCount !== null
                              ? ` · ${formatNumber(messageCount)} ${messageCount === 1 ? 'message' : 'messages'}`
                              : ''}
                          </p>
                          {isAllowed ? (
                            <MemberAvatarsAndList names={memberNames} />
                          ) : (
                            <p className="channel-members">Not read by the assistant.</p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="panel source-section">
                <div className="section-head">
                  <h3>Jira projects</h3>
                  {(jira.configured || jira.projects.length > 0) && (
                    <span className="muted small">
                      {visibleProjects.length} {visibleProjects.length === 1 ? 'project' : 'projects'}
                    </span>
                  )}
                </div>
                {!jira.configured && jira.projects.length === 0 ? (
                  <VerdictCard
                    tone="neutral"
                    icon="info"
                    title="Jira is not connected yet"
                    text="Configure Jira credentials on the server to sync projects and allow questions about @KEY projects."
                  />
                ) : (
                  <>
                    {!jira.configured && (
                      <p className="section-note" role="status" data-testid="jira-demo-note">
                        Loaded from demo data (no Jira site configured)
                      </p>
                    )}
                    <BlockedSummaryCard count={blockedJiraCount} singular="project" plural="projects" />
                    {visibleProjects.length === 0 ? (
                      <EmptyState icon="info" text="No Jira projects synced yet." />
                    ) : (
                      <ul className="channel-grid">
                        {visibleProjects.map((project, idx) => {
                          const info = channelStatusInfo(project.status);
                          const isAllowed = project.status === 'allowed';
                          // K7: member names ONLY when status === 'allowed'.
                          const memberNames = safeAllowedMemberNames(project);
                          const peopleCount = isAllowed
                            ? typeof project.people === 'number'
                              ? project.people
                              : memberNames.length
                            : null;
                          const itemCount = typeof project.items === 'number' ? project.items : null;
                          return (
                            <li
                              key={project.key}
                              className={`channel-card channel-${info.tone}`}
                              style={{ '--i': idx }}
                            >
                              <div className="channel-top">
                                <span className="channel-name">
                                  <span className="chip-status source-jira mono">{project.key}</span>
                                  <span>{project.name}</span>
                                </span>
                                <span className={`chip-status chip-${info.tone}`}>{info.label}</span>
                              </div>
                              <p className="channel-meta">
                                {isAllowed ? (
                                  <>
                                    {peopleCount !== null
                                      ? `${peopleCount} ${peopleCount === 1 ? 'person' : 'people'}`
                                      : 'Jira project'}
                                    {itemCount !== null
                                      ? ` · ${formatNumber(itemCount)} ${itemCount === 1 ? 'item' : 'items'}`
                                      : ''}
                                  </>
                                ) : (
                                  'Jira project'
                                )}
                              </p>
                              {isAllowed ? (
                                <MemberAvatarsAndList names={memberNames} />
                              ) : (
                                <p className="channel-members">Not read by the assistant.</p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </>
                )}
              </section>
            </>
          );
        }}
      </ResourceState>
    </div>
  );
}

export default ChannelsTab;
