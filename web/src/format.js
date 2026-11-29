// Pure formatting helpers shared across UI components and pages.

export function formatLocalTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatShortTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatClock(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function formatDuration(ms) {
  return typeof ms === 'number' ? `${ms.toFixed(2)} ms` : '—';
}

export function getInitials(name) {
  if (!name || typeof name !== 'string') return '?';
  const clean = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

export function normalizeTone(tone) {
  if (tone === 'success' || tone === 'ok') return 'ok';
  if (tone === 'warning' || tone === 'warn') return 'warn';
  if (tone === 'error' || tone === 'danger' || tone === 'stop') return 'stop';
  if (tone === 'info') return 'info';
  if (tone === 'dark') return 'dark';
  return 'neutral';
}
