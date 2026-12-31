#!/usr/bin/env node
// Run every smoke test, continuing after a failure so the summary covers the whole suite.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = path.join(root, 'tests');
const scripts = readdirSync(testsDir)
  .filter((name) => /_smoke\.(?:py|mjs)$/.test(name))
  .sort((a, b) => a.localeCompare(b));

if (!scripts.length) {
  console.error('No smoke test scripts found in tests/');
  process.exit(1);
}

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const failures = [];

for (const name of scripts) {
  const isPython = name.endsWith('.py');
  const command = isPython ? python : process.execPath;
  const args = [path.join(testsDir, name)];
  console.log(`\n=== ${name} ===`);
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${result.error.message} (${seconds}s)`);
  } else if (result.status !== 0) {
    failures.push(name);
    console.error(`FAIL ${name}: exit ${result.status ?? result.signal} (${seconds}s)`);
  } else {
    console.log(`PASS ${name} (${seconds}s)`);
  }
}

if (failures.length) {
  console.error(`\n${failures.length} of ${scripts.length} smoke tests failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`\nAll ${scripts.length} smoke tests passed.`);
