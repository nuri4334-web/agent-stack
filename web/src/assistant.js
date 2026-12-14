// Pure helpers of the assistant robot (S6-05). No network, no storage, no DOM.

/** The feed is read again this often, only while the tab is visible. */
export const FEED_REFRESH_MS = 60000;

/** How many things wait for the person: notifications plus suggestions. */
export function feedCount(feed) {
  const notifications = Array.isArray(feed?.notifications) ? feed.notifications.length : 0;
  const suggestions = Array.isArray(feed?.suggestions) ? feed.suggestions.length : 0;
  return notifications + suggestions;
}

/** The text of the count badge: "" for 0, the number up to 9, "9+" above 9. */
export function badgeText(count) {
  const n = Number.isFinite(count) ? Math.floor(count) : 0;
  if (n <= 0) return '';
  return n > 9 ? '9+' : String(n);
}

/** S6-K30: a mention shows its message; longer than this many characters it can be opened with "Show more". */
export const NOTIFICATION_TEXT_PREVIEW = 160;

/** The message text of a notification as a string ("" when there is none: tasks, old servers). */
export function notificationText(notification) {
  return typeof notification?.text === 'string' && notification.text.trim() !== '' ? notification.text : '';
}

/** Whether the "Show more" button is needed. */
export function notificationTextIsLong(text) {
  return typeof text === 'string' && text.length > NOTIFICATION_TEXT_PREVIEW;
}
