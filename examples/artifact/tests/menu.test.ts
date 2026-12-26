import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import install, { readManifestEntries } from "../index.ts";

const roots: string[] = [];
afterEach(() => {
  for (const cwd of roots.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

function fixture(hasUI = false, choices: (string | undefined)[] = []) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-artifact-"));
  roots.push(cwd);
  const dir = join(cwd, ".artifacts");
  mkdirSync(dir);
  const write = (name: string, entries: unknown[]) =>
    writeFileSync(join(dir, name), JSON.stringify({ artifacts: entries }));
  write("manifest.json", [{ id: "alpha", version: 1 }, { id: "beta", recipe: "PRIVATE", url: "PRIVATE" }]);
  write("manifest.local.json", [{ id: "alpha", version: 2, token: "PRIVATE" }]);
  const sent: { content: string; display: boolean; customType: string }[] = [];
  const options: object[] = [];
  const notices: string[] = [];
  const menus: string[][] = [];
  const ui = {
    select(_title: string, items: string[]) { menus.push(items); return choices.shift(); },
    notify(text: string) { notices.push(text); },
  };
  let run!: (args: string) => Promise<void>;
  let guide!: (event: object) => unknown;
  install({
    registerCommand(name: string, command: { handler: (args: string, context: object) => Promise<void> }) {
      expect(name).toBe("artifact");
      run = args => command.handler(args, { cwd, hasUI, ui });
    },
    registerMessageRenderer() {},
    sendMessage(message: typeof sent[number], delivery: object) { sent.push(message); options.push(delivery); },
    on(name: string, handler: typeof guide) { expect(name).toBe("before_agent_start"); guide = handler; },
  } as unknown as ExtensionAPI);
  return { cwd, dir, run, sent, options, notices, menus, guide, write };
}

test("local overrides shared without leaking arbitrary fields into UI or procedure", async () => {
  const f = fixture(true, ["Update", "alpha · v2"]);
  await f.run("");
  expect(f.menus).toEqual([["Publish", "Update", "Status", "Show"], ["alpha · v2", "beta"]]);
  expect(f.sent).toHaveLength(1);
  expect(f.sent[0]).toMatchObject({ customType: "artifact-procedure", display: true });
  expect(f.options).toEqual([{ deliverAs: "followUp", triggerTurn: true }]);
  expect(f.sent[0].content).toContain("update alpha");
  expect(JSON.stringify(f.sent)).not.toContain("PRIVATE");
});

test("cancel either picker and refuse missing, unknown, and unsafe headless targets", async () => {
  const f = fixture(true, [undefined, "Show", undefined]);
  await f.run("");
  await f.run("");
  expect(f.sent).toHaveLength(0);
  const headless = fixture();
  for (const arg of ["", "show", "update", "show unknown", "update beta extra", "publish --force", "delete"]) {
    await headless.run(arg);
  }
  expect(headless.sent).toHaveLength(0);
  expect(headless.notices.length).toBeGreaterThan(0);
});

test("publish, status and inspect provide bounded workflow instructions", async () => {
  const f = fixture();
  for (const arg of ["create", "status", "inspect beta"]) await f.run(arg);
  expect(f.sent).toHaveLength(3);
  expect(f.sent[0].content).toContain("validate");
  expect(f.sent[0].content).toContain("explicit confirmation");
  expect(f.sent[1].content).toContain("status");
  expect(f.sent[2].content).toContain("show beta");
  expect(JSON.stringify(f.sent)).not.toContain("PRIVATE");
});

test("skip unsafe ids, malformed data, symlinks and oversized inputs", () => {
  const f = fixture();
  f.write("manifest.json", [null, {}, { id: "--force" }, { id: "evil\nrun" }, { id: "a;cmd" }, { id: 42 }]);
  writeFileSync(join(f.dir, "manifest.local.json"), "{");
  expect(readManifestEntries(f.cwd)).toEqual([]);
  f.write("manifest.local.json", [{ id: "oversized", title: "x".repeat(1024 * 1024) }]);
  rmSync(join(f.dir, "manifest.json"));
  writeFileSync(join(f.cwd, "external"), JSON.stringify({ artifacts: [{ id: "external" }] }));
  symlinkSync(join(f.cwd, "external"), join(f.dir, "manifest.json"));
  expect(readManifestEntries(f.cwd)).toEqual([]);
});

test("only relevant prompts receive guidance and unrelated sections survive", () => {
  const f = fixture();
  const sections = { other: "keep" };
  const systemPromptOptions = { sections };
  f.guide({ prompt: "Publish an artifact", systemPromptOptions });
  expect(sections).toHaveProperty("artifact_workflow");
  f.guide({ systemPromptOptions });
  expect(sections).toEqual({ other: "keep" });
  f.guide({ prompt: "Review this code", systemPromptOptions });
  expect(sections).toEqual({ other: "keep" });
});
