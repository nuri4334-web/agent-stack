// Size and place of the window, remembered between starts.
const fs = require('node:fs');

const MIN = { width: 360, height: 560 };
const DEFAULT = { width: 1100, height: 780 };

/** Saved bounds that are still usable on these screens (work areas), else the default size in the middle. */
function restoreBounds(saved, workAreas) {
  const number = (value) => Number.isFinite(value);
  if (!saved || !['x', 'y', 'width', 'height'].every((key) => number(saved[key]))) return { ...DEFAULT };
  const width = Math.max(MIN.width, saved.width);
  const height = Math.max(MIN.height, saved.height);
  // Enough of the title bar must be on a screen to drag the window.
  const visible = workAreas.some(
    (area) =>
      saved.x + width > area.x + 80 && saved.x < area.x + area.width - 80 &&
      saved.y >= area.y - 10 && saved.y < area.y + area.height - 40,
  );
  return visible ? { x: saved.x, y: saved.y, width, height } : { width, height };
}

function readState(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function writeState(file, changes) {
  try {
    fs.writeFileSync(file, JSON.stringify({ ...readState(file), ...changes }));
  } catch {
    // Remembering the window is a comfort, never a reason to fail.
  }
}

module.exports = { restoreBounds, readState, writeState, MIN, DEFAULT };
