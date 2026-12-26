import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const execute = promisify(execFile);
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const node = quote(process.execPath);
const compiler = quote(join(root, 'node_modules/typescript/bin/tsc'));

const workflows = [
  { name: 'confirms a successful project typecheck', status: 'success' },
  { name: 'returns located compiler errors for a failed verification', status: 'failure' },
  { name: 'rejects a success sentinel followed by a nonzero exit', status: 'failure' },
  { name: 'rejects malformed JSON completion', status: 'failure' },
  { name: 'reports a deadline after a success candidate', status: 'timeout' },
  { name: 'rejects a zero exit without its required result', status: 'result_missing' },
] as const;

for (const [index, workflow] of workflows.entries()) {
  // Given a finite verification, when actual Pi runs monitor_start, then the
  // original session receives the terminal outcome rather than a ready signal.
  test(`real Pi ${workflow.name}`, { timeout: 180_000 }, async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'pi-verification-e2e-'));
    mkdirSync(join(root, '.e2e'), { recursive: true });
    const evidence = mkdtempSync(join(root, '.e2e/native-monitor-'));
    try {
      const agent = join(temporary, 'agent');
      mkdirSync(agent, { mode: 0o700 });
      const invalid = join(temporary, 'invalid-verification.ts');
      writeFileSync(invalid, 'const value: number = "invalid type";\n');
      const commands = [
        `if ${node} ${compiler} --noEmit -p ${quote(join(root, 'tsconfig.extensions.json'))}; then printf 'FINAL {"ok":true}\\n'; else code=$?; printf 'FAILED {"ok":false,"exitCode":%s}\\n' "$code"; exit "$code"; fi`,
        `if ${node} ${compiler} --noEmit --strict --skipLibCheck ${quote(invalid)}; then printf 'FINAL {"ok":true}\\n'; else code=$?; printf 'FAILED {"ok":false,"exitCode":%s}\\n' "$code"; exit "$code"; fi`,
        `printf 'FINAL {"ok":true}\\n'; exit 7`,
        `printf 'FINAL {broken\\n'`,
        `${node} -e ${quote('console.log(\'FINAL {"ok":true}\'); setTimeout(() => {}, 10000)')}`,
        `printf 'verification produced no result\\n'`,
      ];
      const spec = {
        route: 'direct', expected: [workflow.status],
        jobs: [{ command: commands[index], description: workflow.name,
          result_pattern: '^FINAL (?<json>.*)$', failure_pattern: '^FAILED (?<json>.*)$',
          completion: 'exit', timeout_ms: index === 4 ? 1500 : 120_000 }],
      };
      const specPath = join(evidence, 'spec.json');
      const trace = join(evidence, 'events.jsonl');
      writeFileSync(specPath, JSON.stringify(spec, null, 2));
      const child = execute(process.execPath, [
        join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
        '--offline', '-ne', '-ns', '-np', '-nc', '--no-session', '--no-builtin-tools',
        '-e', join(root, 'packages/monitor/tests/transport-matrix-fixture.ts'),
        '--model', 'monitor-transport-offline/scripted', '--print', '--mode', 'json', '--no-approve', '--no-themes',
        'Run the finite verification and return its actual terminal outcome.',
      ], { cwd: temporary, env: { PATH: process.env.PATH ?? '', HOME: temporary,
        PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_TELEMETRY: '0', PI_SKIP_VERSION_CHECK: '1',
        MONITOR_TRANSPORT_SPEC: specPath, MONITOR_TRANSPORT_TRACE: trace },
        timeout: 160_000, maxBuffer: 4 * 1024 * 1024 });
      child.child.stdin?.end();
      const result = await child.catch(error => {
        writeFileSync(join(evidence, 'pi.jsonl'), typeof error.stdout === 'string' ? error.stdout : '');
        writeFileSync(join(evidence, 'stderr.txt'), typeof error.stderr === 'string' ? error.stderr : '');
        throw error;
      });
      writeFileSync(join(evidence, 'pi.jsonl'), result.stdout);
      writeFileSync(join(evidence, 'stderr.txt'), result.stderr);
      const events = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const terminals = events.filter(event => event.kind === 'tool_result' && event.event.toolName === 'monitor_start');
      const requests = events.filter(event => event.kind === 'request');
      assert.equal(terminals.length, 1);
      assert.equal(requests.length, 2);
      assert.ok(events.indexOf(terminals[0]) < events.indexOf(requests[1]));
      const terminal = terminals[0].event;
      const returned = requests[1].messages.filter((message: { role: string }) => message.role === 'toolResult');
      assert.equal(returned.length, 1);
      assert.equal(terminal.toolCallId, 'direct-0');
      assert.equal(returned[0].toolCallId, terminal.toolCallId);
      assert.equal(returned[0].toolName, 'monitor_start');
      assert.equal(returned[0].details.monitorId, terminal.details.monitorId);
      assert.deepEqual(returned[0].details.result, terminal.details.result);
      assert.equal(terminal.details.result.status, workflow.status);
      assert.equal(terminal.details.result.completion, 'exit');
      assert.ok(terminal.details.monitorId);
      assert.equal(events.filter(event => event.kind === 'send').length, 0);
      assert.ok(JSON.stringify(returned[0].content).includes(`status=${workflow.status}`));
      if (index === 0) assert.deepEqual(terminal.details.result.result, { ok: true });
      if (index === 1) {
        assert.equal(terminal.details.result.result.ok, false);
        assert.ok(terminal.details.result.result.exitCode > 0);
        assert.ok(JSON.stringify(returned[0].content).includes('TS2322'));
        assert.ok(JSON.stringify(returned[0].content).includes('invalid-verification.ts'));
      }
      if (index === 2 || index === 4) assert.ok(terminal.details.result.output.includes('[stdout] FINAL {"ok":true}'));
      if (index === 2) {
        assert.equal(terminal.details.result.exitCode, 7);
        assert.equal(terminal.details.result.reason, 'process_exit');
      }
      if (index === 3) assert.equal(terminal.details.result.reason, 'invalid_json_result');
      if (index === 4) {
        assert.equal(terminal.details.result.reason, 'timeout');
        assert.equal(terminal.details.result.timeoutMs, 1500);
      }
      if (index === 5) {
        assert.equal(terminal.details.result.exitCode, 0);
        assert.equal(terminal.details.result.expected, spec.jobs[0].result_pattern);
      }
      const wire = result.stdout.trim().split('\n').map(line => JSON.parse(line));
      const starts = wire.filter(event => event.type === 'tool_execution_start' && event.toolName === 'monitor_start');
      assert.equal(starts.length, 1);
      assert.equal(starts[0].toolCallId, terminal.toolCallId);
      const final = wire.filter(event => event.type === 'message_end' && event.message.role === 'assistant' && event.message.stopReason === 'stop');
      assert.equal(final.length, 1);
      assert.equal(final[0].message.provider, 'monitor-transport-offline');
      assert.deepEqual(final[0].message.content, [{ type: 'text', text: 'TRANSPORT_MATRIX_READY' }]);
      assert.equal(result.stderr, '');
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}
