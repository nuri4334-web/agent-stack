// The commit a folder is at, read straight from .git: GitHub Desktop users have no `git` command (S7-06).
// Used by the web build (it records the commit in web/dist) and by the desktop app (it compares).
const fs = require('node:fs');
const path = require('node:path');

const COMMIT = /^[0-9a-f]{40,64}$/;

function read(file) {
  try {
    return fs.readFileSync(file, 'utf-8').trim();
  } catch {
    return '';
  }
}

/** The commit id of HEAD, or null when there is no git folder or it cannot be read. */
function readCommit(root) {
  let gitDir = path.join(root, '.git');
  const pointer = read(gitDir); // a worktree has a file "gitdir: <path>" instead of a folder
  if (pointer.startsWith('gitdir:')) gitDir = path.resolve(root, pointer.slice('gitdir:'.length).trim());
  const head = read(path.join(gitDir, 'HEAD'));
  if (COMMIT.test(head)) return head;
  if (!head.startsWith('ref:')) return null;
  const ref = head.slice('ref:'.length).trim();
  const common = read(path.join(gitDir, 'commondir'));
  const dirs = [gitDir, ...(common ? [path.resolve(gitDir, common)] : [])];
  for (const dir of dirs) {
    const value = read(path.join(dir, ref));
    if (COMMIT.test(value)) return value;
    for (const line of read(path.join(dir, 'packed-refs')).split('\n')) {
      const [id, name] = line.trim().split(' ');
      if (name === ref && COMMIT.test(id)) return id;
    }
  }
  return null;
}

module.exports = { readCommit };
