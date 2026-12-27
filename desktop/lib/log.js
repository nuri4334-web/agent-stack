// The server output kept in a file that does not grow for ever: server.log and one older server.log.1.
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024;

function createLog(file, maxBytes = MAX_BYTES) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    // No log yet.
  }
  return {
    file,
    write(chunk) {
      try {
        if (size > 0 && size + chunk.length > maxBytes) {
          fs.renameSync(file, `${file}.1`);
          size = 0;
        }
        fs.appendFileSync(file, chunk);
        size += chunk.length;
      } catch {
        // A log that cannot be written (e.g. open in an editor) must not stop the app.
      }
    },
  };
}

module.exports = { createLog, MAX_BYTES };
