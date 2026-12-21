// Installs the free clip tools into this folder the first time (about 700 MB). Later starts skip straight past it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VENV_PYTHON } from './src/clipper.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const wanted = createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'requirements.txt'))).digest('hex');
const marker = path.join(ROOT, '.venv', 'installed.txt');
const installed = () => fs.existsSync(VENV_PYTHON) && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === wanted;
const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT }).status === 0;

function findPython() {
  const options = process.platform === 'win32' ? [['py', '-3'], ['python']] : [['python3'], ['/opt/homebrew/bin/python3'], ['/usr/local/bin/python3']];
  return options.find(([cmd, ...a]) => {
    const r = spawnSync(cmd, [...a, '-c', 'import sys; print(sys.version_info >= (3, 10))'], { encoding: 'utf8' });
    return r.status === 0 && r.stdout.trim() === 'True';
  });
}

if (!installed()) {
  console.log('\n  First start: installing the free clip tools. This takes a few minutes.\n');
  const python = findPython();
  if (!python) {
    console.error('  Python is missing. Install it from https://www.python.org/downloads/ and start the app again.\n');
    process.exit(1);
  }
  const ok = (fs.existsSync(VENV_PYTHON) || run(python[0], [...python.slice(1), '-m', 'venv', '.venv']))
    && run(VENV_PYTHON, ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', '-r', 'requirements.txt']);
  if (!ok) {
    console.error('\n  Installing didn’t finish. Check your internet and start the app again.\n');
    process.exit(1);
  }
  fs.writeFileSync(marker, wanted);
} else {
  // YouTube changes often, and an old downloader stops working, so refresh it about once a week.
  const age = Date.now() - fs.statSync(marker).mtimeMs;
  if (age > 7 * 86400e3 && run(VENV_PYTHON, ['-m', 'pip', 'install', '-q', '--upgrade', '--disable-pip-version-check', 'yt-dlp[default]'])) {
    fs.writeFileSync(marker, wanted);
  }
}
