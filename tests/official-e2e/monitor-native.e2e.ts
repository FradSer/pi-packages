import { execFile, type PromiseWithChild } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const execute = promisify(execFile);

async function retainPiOutput(child: PromiseWithChild<{ stdout: string; stderr: string }>, evidence: string) {
  child.child.stdin?.end();
  try {
    const result = await child;
    writeFileSync(join(evidence, 'pi.jsonl'), result.stdout);
    writeFileSync(join(evidence, 'stderr.txt'), result.stderr);
    return result;
  } catch (error) {
    const stdout = error && typeof error === 'object' && 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : '';
    const stderr = error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : '';
    writeFileSync(join(evidence, 'pi.jsonl'), stdout);
    writeFileSync(join(evidence, 'stderr.txt'), stderr);
    throw error;
  }
}

// Given isolated Pi + the existing local provider, when its monitor runs a real
// child, then the terminal result returns to the original session exactly once.
test('real Pi delivers its monitored child result to the original session', { timeout: 120_000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'pi-monitor-e2e-'));
  mkdirSync(join(root, '.e2e'), { recursive: true });
  const evidence = mkdtempSync(join(root, '.e2e/native-monitor-'));
  const trace = join(evidence, 'events.jsonl');
  try {
    const agent = join(temporary, 'agent');
    mkdirSync(agent, { mode: 0o700 });
    const child = execute(process.execPath, [
      join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
      '--offline', '-ne', '-ns', '-np', '-nc', '--no-session', '--no-builtin-tools',
      '-e', join(root, 'packages/monitor/tests/native-fixture.ts'),
      '--model', 'monitor-offline/scripted', '--print', '--mode', 'json', '--no-approve', '--no-themes',
      'Verify offline monitor.',
    ], {
      cwd: temporary,
      env: {
        PATH: process.env.PATH ?? '', HOME: temporary,
        PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_TELEMETRY: '0', PI_SKIP_VERSION_CHECK: '1',
        PI_MONITOR_NATIVE_TRACE: trace, PI_MONITOR_NATIVE_CASE: 'standalone',
      },
      timeout: 100_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    // Pi reads piped stdin before starting; explicitly finish the empty input.
    const { stdout, stderr } = await retainPiOutput(child, evidence);
    const events = readFileSync(trace, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const requests = events.filter((event) => event.kind === 'request');
    const terminals = events.filter((event) => event.kind === 'tool_result' && event.event.toolName === 'monitor_start');
    const sends = events.filter((event) => event.kind === 'send' && event.message.customType === 'monitor-result');
    assert.equal(requests.length, 2);
    assert.equal(terminals.length, 1);
    assert.equal(sends.length, 0); // Headless Pi returns directly, without a duplicate wake.
    const terminal = terminals[0];
    assert.ok(terminal.event.details.monitorId);
    assert.equal(terminal.event.details.result.status, 'success');
    assert.equal(terminal.event.details.result.matched, 'DONE_NATIVE');
    assert.ok(requests[1].at >= terminal.at);
    const returned = requests[1].messages.filter((message: { role: string }) => message.role === 'toolResult');
    assert.equal(returned.length, 1);
    assert.equal(returned[0].toolName, 'monitor_start');
    if (typeof terminal.event.toolCallId !== 'string' || !terminal.event.toolCallId.trim()) throw new Error('Nonempty terminal toolCallId is required');
    assert.equal(returned[0].toolCallId, terminal.event.toolCallId);
    assert.ok(JSON.stringify(returned[0].content).includes('DONE_NATIVE'));
    assert.ok(!JSON.stringify(returned.map((message: { content: unknown }) => message.content)).includes('PRIVATE_PROGRESS'));
    assert.ok(!requests[1].activeTools.includes('monitor_stop'));
    assert.ok(requests[1].activeTools.includes('fixture_foreign'));
    const wire = stdout.trim().split('\n').map((line) => JSON.parse(line));
    const starts = wire.filter((event) => event.type === 'tool_execution_start' && event.toolName === 'monitor_start');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].toolCallId, terminal.event.toolCallId);
    const final = wire.filter((event) => event.type === 'message_end' && event.message.role === 'assistant' && event.message.stopReason === 'stop');
    assert.equal(final.length, 1);
    assert.equal(final[0].message.provider, 'monitor-offline');
    assert.deepEqual(final[0].message.content, [{ type: 'text', text: 'MONITOR_NATIVE_READY' }]);
    assert.equal(stderr, '');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

// Given a CLI startup failure, when Pi rejects the provider, then its raw
// diagnostics survive without invoking a model or keeping temporary settings.
test('real Pi startup failures retain subprocess diagnostics', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'pi-monitor-e2e-failure-'));
  mkdirSync(join(root, '.e2e'), { recursive: true });
  const evidence = mkdtempSync(join(root, '.e2e/native-monitor-'));
  let failed = false;
  try {
    const child = execute(process.execPath, [
      join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
      '--offline', '-ne', '-ns', '-np', '-nc', '--no-session', '--no-tools', '--no-themes',
      '--provider', 'offline-e2e-missing-provider', '--model', 'missing', '--print', 'Never call a model.',
    ], { cwd: temporary, env: { PATH: process.env.PATH ?? '', HOME: temporary, PI_CODING_AGENT_DIR: join(temporary, 'agent'), PI_OFFLINE: '1', PI_TELEMETRY: '0', PI_SKIP_VERSION_CHECK: '1' }, timeout: 60_000 });
    try { await retainPiOutput(child, evidence); } catch { failed = true; }
    assert.equal(failed, true);
    assert.equal(existsSync(join(evidence, 'pi.jsonl')), true);
    assert.ok(readFileSync(join(evidence, 'stderr.txt'), 'utf8').includes('offline-e2e-missing-provider'));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  assert.equal(existsSync(temporary), false);
});
