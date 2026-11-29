// Verify the shipped archives in Pi's real npm directory, not Bun's workspace links.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "pi-agent-teams-packed-"));
const emptyConfig = join(root, "npmrc");
writeFileSync(emptyConfig, "");
const env = {
  PATH: process.env.PATH,
  HOME: root,
  TMPDIR: root,
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_CONFIG_HOME: join(root, "config"),
  PI_OFFLINE: "1",
  PI_TELEMETRY: "0",
  PI_SKIP_VERSION_CHECK: "1",
  npm_config_userconfig: emptyConfig,
  npm_config_globalconfig: join(root, "global-npmrc"),
  npm_config_cache: join(root, "npm-cache"),
};
const run = (command, args, cwd, extra = {}) =>
  execFileSync(command, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 120_000 });
const tools = ["message", "agent_start", "agent_input", "agent_stop", "agent_list", "subagents_enable"];
const retired = ["create_task", "get_task", "list_tasks", "update_task"];
const source = (name) => "npm:@fradser/pi-" + name;

try {
  const tarballs = ["kit", "subagents", "agent-teams"].map((name) => resolve(root,
    run("bun", ["pm", "pack", "--destination", root, "--quiet", "--cwd", join(repo, "packages", name)], repo)
      .trim().split("\n").at(-1)));
  const agentDir = join(root, "agent");
  const npmDir = join(agentDir, "npm");
  const cwd = join(root, "project");
  mkdirSync(npmDir, { recursive: true });
  mkdirSync(cwd);
  writeFileSync(join(npmDir, "package.json"), '{"private":true}');
  run("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
    "--legacy-peer-deps", "--install-strategy=hoisted", ...tarballs], npmDir);
  const modules = join(npmDir, "node_modules");
  // The host supplies these peers in a real Pi install; re-use the pinned
  // checkout cohort rather than fetching newer peers inside the regression.
  for (const peer of ["@earendil-works", "typebox"]) {
    symlinkSync(realpathSync(join(repo, "node_modules", peer)), join(modules, peer), "dir");
  }
  assert.ok(existsSync(join(modules, "@fradser/pi-subagents/index.ts")), "fixture must be hoisted");
  assert.ok(!existsSync(join(modules, "@fradser/pi-agent-teams/node_modules/@fradser/pi-subagents/index.ts")),
    "fixture must not supply a nested fallback");
  writeFileSync(join(agentDir, "auth.json"), '{"install-wiring":{"type":"api_key","key":"disposable-fixture"}}');
  const cli = process.env.PI_PACKED_TEST_CLI ?? join(repo, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
  for (const order of [["agent-teams"], ["subagents", "agent-teams"], ["agent-teams", "subagents"]]) {
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
      packages: order.map(source), defaultProjectTrust: "never", enableAnalytics: false,
      extensions: ["-builtin:mcp", "-builtin:llama.cpp", "-builtin:codemode", "-builtin:tool-search"],
    }));
    const loaded = JSON.parse(run(process.execPath, [
      "--import", join(repo, "node_modules/tsx/dist/loader.mjs"),
      join(repo, "tests/install-wiring/loader.ts"),
    ], cwd, { PI_CODING_AGENT_DIR: agentDir }));
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(loaded.settingsErrors, []);
    const registrants = loaded.extensions.flatMap((extension) => extension.tools.map((tool) => tool.name));
    for (const name of tools) {
      assert.equal(registrants.filter((tool) => tool === name).length, 1,
        order.join(" + ") + ": expected exactly one " + name + "; saw " + registrants.join(", "));
    }
    assert.ok(!retired.some((name) => registrants.includes(name)), "retired task plugin was loaded");
    const output = run(process.execPath, [cli, "--print", "--no-session", "--no-context-files",
      "--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve", "--provider", "install-wiring",
      "--model", "deterministic", "--thinking", "off", "--extension", join(repo, "tests/install-wiring/provider.ts"),
      "Verify the packed installation"], cwd, { PI_CODING_AGENT_DIR: agentDir });
    const prefix = "INSTALL_WIRING_REPORT ";
    const rows = output.split("\n").filter((line) => line.startsWith(prefix));
    assert.equal(rows.length, 1, output);
    const active = new Set(JSON.parse(rows[0].slice(prefix.length)).tools.map((tool) => tool.name));
    for (const name of tools) assert.ok(active.has(name), "Pi CLI is missing " + name);
    assert.ok(!retired.some((name) => active.has(name)));
    console.log("PASS " + order.join(" + "));
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
