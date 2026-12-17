import Icon from '../Icon';
import { CHAT_TEXTS } from '../redesignTexts';
import { ProviderIcon, SideMenuGroup } from '../ui';

/**
 * "Sources" side menu of the Chat screen: the Slack channels, Jira projects and GitHub repositories the person
 * can reach (the same lists the question box uses). A click only adds the target to the question box.
 */
export default function SourcesMenu({ channels = [], projects = [], repos = [], loaded = {}, onPick }) {
  const groups = [
    {
      id: 'slack',
      title: CHAT_TEXTS.groupSlack,
      empty: CHAT_TEXTS.noChannels,
      loaded: loaded.slack,
      items: channels.map((name) => ({
        id: `slack-${name}`,
        label: name,
        leading: <Icon name="hash" size={16} />,
        attrs: { 'data-testid': `source-slack-${name}` },
        onSelect: () => onPick?.('slack', name),
      })),
    },
    {
      id: 'jira',
      title: CHAT_TEXTS.groupJira,
      empty: CHAT_TEXTS.noProjects,
      loaded: loaded.jira,
      items: projects.map((project) => ({
        id: `jira-${project.key}`,
        label: project.name ? `@${project.key} ${project.name}` : `@${project.key}`,
        leading: <Icon name="database" size={16} />,
        attrs: { 'data-testid': `source-jira-${project.key}` },
        onSelect: () => onPick?.('jira', project.key),
      })),
    },
    {
      id: 'github',
      title: CHAT_TEXTS.groupGithub,
      empty: CHAT_TEXTS.noRepos,
      loaded: loaded.github,
      items: repos.map((name) => ({
        id: `github-${name}`,
        label: name,
        leading: <Icon name="repo" size={16} />,
        attrs: { 'data-testid': `source-github-${name}` },
        onSelect: () => onPick?.('github', name),
      })),
    },
  ];

  return (
    <nav className="sources-menu" aria-label={CHAT_TEXTS.sourcesLabel} data-testid="sources-menu">
      <h2 className="side-heading">{CHAT_TEXTS.sourcesTitle}</h2>
      {groups.map((group) => (
        <div key={group.id} className="sources-group">
          <SideMenuGroup
            title={group.title}
            icon={<ProviderIcon provider={group.id} size={22} />}
            items={group.items}
            ariaLabel={group.title}
          />
          {group.items.length === 0 && (
            <p className="side-empty">{group.loaded ? group.empty : CHAT_TEXTS.loadingSources}</p>
          )}
        </div>
      ))}
    </nav>
  );
}
