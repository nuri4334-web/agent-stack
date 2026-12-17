// Texts of the redesign (S6-30). English, sentence case. Kept in their own constants so the exact-value tests
// of the older text modules (BROWSE_TEXTS, GITHUB_TEXTS, SEARCH_TEXTS, uiTexts) stay untouched.

export const TOPBAR_TEXTS = {
  bellLabel: 'Notifications',
};

export const CHAT_TEXTS = {
  pageTitle: "Ask about your team's Slack and Jira",
  greeting: (name) => (name ? `Hi ${name}, what would you like to know?` : 'Hi, what would you like to know?'),
  sourcesTitle: 'Sources',
  sourcesLabel: 'Sources',
  groupSlack: 'Slack',
  groupJira: 'Jira',
  groupGithub: 'GitHub',
  noChannels: 'No channels yet.',
  noProjects: 'No projects yet.',
  noRepos: 'No repositories yet.',
  loadingSources: 'Loading…',
  pickSource: 'Pick a source',
  pickSlack: 'Slack channel',
  pickJira: 'Jira project',
  pickGithub: 'GitHub repository',
  sendLabel: 'Send',
  suggestionsLabel: 'Ready-made questions',
  suggestionHint: 'Fills the question box. Nothing is sent until you press Send.',
  infoMasked: 'Sensitive data is masked before it reaches the AI.',
  infoLink: 'How does it work?',
  threadLabel: 'Conversation',
};

export const SUGGESTION_TEMPLATES = {
  slack: { title: 'Summarize a channel', text: (name) => `What happened in #${name} this week?` },
  jira: { title: 'List open tasks', text: (key) => `Open tasks in @${key}` },
  github: { title: 'Explain a repository', text: (name) => `Explain how repo:${name} works` },
};

export const AUTH_TEXTS = {
  loginTitle: 'Welcome back',
  loginLead: 'Sign in with your Agent Stack account to continue.',
  showPassword: 'Show password',
  hidePassword: 'Hide password',
  passwordRule: 'At least 12 characters.',
  inviteOnce: 'This invite link works only once.',
};

/** Texts of the Slack tab (S6-30 phase 3). */
export const SLACK_TEXTS = {
  channelsTitle: 'Channels',
  channelsLabel: 'Channels',
  assistantLabel: 'Assistant',
  refresh: 'Refresh',
  composeLabel: 'Message',
  composeHint: 'You will see a preview and approve it before anything is sent.',
  pendingTitle: 'Waiting for your approval',
  pendingNone: 'Nothing is waiting for your approval.',
  askTitle: 'Ask this channel',
  askHint: 'Fills the question box in Chat. Nothing is sent until you press Send there.',
  askPlaceholder: 'Ask about this channel…',
  askButton: 'Ask',
  askSuggestions: ['What was discussed today?', 'Summarize the last week.'],
  pickTitle: 'Pick a channel',
};

/** Texts of the Jira tab (S6-30 phase 4). Every number counts only the tasks loaded so far. */
export const JIRA_TEXTS = {
  projectsTitle: 'Projects',
  projectsLabel: 'Projects',
  viewsTitle: 'Views',
  viewsNote: 'Counts show loaded tasks only.',
  viewAll: 'All tasks',
  viewMine: 'Assigned to me',
  viewUnassigned: 'Unassigned',
  statTotal: 'Loaded tasks',
  statMine: 'Assigned to me',
  statUnassigned: 'Unassigned',
  statHint: 'loaded so far',
  colTask: 'Task',
  colStatus: 'Status',
  colAssignee: 'Assignee',
  emptyView: 'No loaded tasks in this view.',
  shown: (shown, loaded) => (shown === loaded ? `Showing ${loaded} loaded tasks` : `Showing ${shown} of ${loaded} loaded tasks`),
  askButton: 'Ask about this project',
  pickTitle: 'Pick a project',
};

/** Texts of the GitHub tab (S6-30 phase 5). */
export const GITHUB_PAGE_TEXTS = {
  reposTitle: 'Repositories',
  reposLabel: 'Repositories',
  filterLabel: 'Filter repositories',
  filterPlaceholder: 'Filter repositories…',
  filterEmpty: 'No repository matches.',
  filesTitle: 'Files',
  colName: 'Name',
  colDescription: 'Description',
  securityCheck: 'Security check',
  assistantLabel: 'Ask the repo',
  askTitle: 'Ask the repo',
  askHint: 'Fills the question box in Chat. Nothing is sent until you press Send there.',
  askPlaceholder: 'Ask about this repository…',
  askButton: 'Ask',
  askSuggestions: ['Summarize the architecture of this project.', 'How are the tests run?', 'Explain the main steps of the main flow.'],
  pickTitle: 'Pick a repository',
  fileBackIcon: 'Back to map',
};

/** Texts of the Security admin pages (S6-30 phase 6). */
export const SECURITY_PAGE_TEXTS = {
  menuLabel: 'Security',
  groupMonitor: 'Monitor',
  groupSetup: 'Setup',
  overviewTitle: 'Security overview',
  statQuestions: 'Questions',
  statStopped: 'Stopped',
  statMasked: 'Masked values',
  statFlagged: 'Flagged messages',
  resultsTitle: 'Request results',
  resultsAnswered: 'Answered',
  resultsStopped: 'Stopped',
  resultsCenter: 'requests',
  reasonsTitle: 'Stop reasons',
  recentTitle: 'Recent activity',
  colTime: 'Time',
  colUser: 'User',
  colSource: 'Source',
  colResult: 'Result',
  colDuration: 'Duration',
  colChecks: 'Safety checks',
  colOpen: 'Open',
};
