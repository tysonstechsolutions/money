// Runs clipper/clipper.py, the part that downloads, listens and cuts. See setup.js for how it gets installed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'clipper', 'clipper.py');
export const VENV_PYTHON = path.join(ROOT, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));

const running = new Set();
process.on('exit', () => running.forEach((p) => p.kill()));

export class Clipper {
  constructor(modelDir) {
    this.modelDir = modelDir;
  }

  run(args, onProgress = () => {}, signal) {
    const python = process.env.CLIPPER_PYTHON || VENV_PYTHON;
    if (!fs.existsSync(python)) return Promise.reject(new Error('The clip tools aren’t installed yet. Close the app and start it again to install them.'));
    return new Promise((resolve, reject) => {
      const p = spawn(python, [SCRIPT, ...args], { signal, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
      running.add(p);
      let buffer = '';
      let last = null;
      let err = '';
      p.stdout.setEncoding('utf8').on('data', (d) => {
        const parts = (buffer + d).split('\n');
        buffer = parts.pop();
        for (const line of parts) {
          let m;
          try { m = JSON.parse(line); } catch { continue; }
          if ('progress' in m) onProgress(m.progress);
          else last = m;
        }
      });
      p.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-4000); });
      p.on('error', reject);
      p.on('close', () => {
        running.delete(p);
        if (last?.result) return resolve(last.result);
        if (!last?.error) console.error(err);
        return reject(new Error(last?.error || 'The clip maker stopped unexpectedly.'));
      });
    });
  }

  check() {
    return this.run(['check']).then(() => true, () => false);
  }

  download(url, folder, onProgress, signal) {
    return this.run(['download', url, folder], onProgress, signal);
  }

  async transcribe(folder, settings, onProgress, signal) {
    const file = path.join(folder, 'transcript.json'); // already there if the app was restarted after this step
    if (!fs.existsSync(file)) await this.run(['transcribe', folder, settings.speechModel, this.modelDir, settings.language], onProgress, signal);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  render(folder, name, spec, onProgress, signal) {
    const source = path.join(folder, fs.readdirSync(folder).find((f) => /^source\.(?!.*\.(part|ytdl)$)/.test(f)));
    const file = path.join(folder, `${name}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...spec, source }));
    return this.run(['render', file], onProgress, signal);
  }
}
