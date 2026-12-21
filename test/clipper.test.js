// The real clip maker on a tiny made-up video. Skipped until setup.js has installed the clip tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Clipper, VENV_PYTHON } from '../src/clipper.js';

const skip = fs.existsSync(VENV_PYTHON) ? false : 'clip tools not installed';

test('makes a vertical captioned clip of the right length', { skip }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'clip test-')); // the space in the name is deliberate
  const clipper = new Clipper(path.join(folder, 'models'));
  const { ffmpeg } = await clipper.run(['check']);
  const source = path.join(folder, 'source.mp4');
  spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=640x360:d=6:r=25', '-f', 'lavfi', '-i', 'sine=d=6', '-pix_fmt', 'yuv420p', source]);
  const out = path.join(folder, 'out.mp4');
  const seen = [];
  const result = await clipper.render(folder, 'clip0', { start: 1, end: 5, hook: 'It’s {a} test', words: [['Hello', 1.2, 1.6], ['there.', 1.6, 2]], out }, (p) => seen.push(p));
  assert.deepEqual(result.layouts, ['fit'], 'no faces, so the whole frame is shown');
  const info = spawnSync(ffmpeg, ['-hide_banner', '-i', out], { encoding: 'utf8' }).stderr;
  assert.match(info, /1080x1920/);
  assert.match(info, /Duration: 00:00:0[34]\.\d/);
  assert.match(info, /Audio: aac/);
  assert.ok(seen.length > 1);
});

test('explains a broken file instead of crashing', { skip }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
  fs.writeFileSync(path.join(folder, 'source.mp4'), 'not a video');
  await assert.rejects(new Clipper(folder).run(['transcribe', folder, 'base', folder, 'en']), /isn't a video/);
});
