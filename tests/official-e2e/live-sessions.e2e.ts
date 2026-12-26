import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

// Exercise the actual host platform. A successful RPC alone can hide a
// session_start failure because Pi reports extension errors out of band.
test('Pi RPC starts live-sessions quietly and only opens a control directory on Unix', () => {
  const windows = process.platform === 'win32';
  const home = mkdtempSync(join(windows ? tmpdir() : '/tmp', 'pi-rpc-'));
  const control = join(home, 's');
  try {
    const result = spawnSync(process.execPath, [
      join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
      '--offline', '-ne', '-ns', '-np', '-nc', '--no-session', '--no-builtin-tools',
      '-e', join(root, 'packages/utils/extensions/live-sessions.ts'),
      '--mode', 'rpc', '--no-approve', '--no-themes',
    ], {
      cwd: home,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home,
        HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: join(home, 'agent'),
        PI_OFFLINE: '1', PI_TELEMETRY: '0', PI_SKIP_VERSION_CHECK: '1',
        PI_UTILS_LIVE_SESSIONS_DIR: control,
      },
      input: '{"type":"get_commands"}\n',
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /unsafe_directory|extension error/i);
    const events = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.deepEqual(events.filter(e => e.type === 'extension_error' || e.method === 'notify'), []);
    const reply = events.find(e => e.type === 'response' && e.command === 'get_commands');
    assert.equal(reply?.success, true, result.stdout);
    assert.ok(reply.data.commands.some((cmd: { name: string }) => cmd.name === 'live-sessions'));
    assert.equal(existsSync(control), !windows);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
