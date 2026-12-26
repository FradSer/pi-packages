import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerMonitor from "../index.ts";

test("resume renders delivery-only monitor results from saved content", () => {
  initTheme("dark");
  const theme = { fg: (_token: string, text: string) => text, bg: (_token: string, text: string) => text, bold: (text: string) => text };
  const renderers = new Map();
  registerMonitor({
    registerMessageRenderer: (name: string, renderer: unknown) => renderers.set(name, renderer),
    registerTool() {}, registerCommand() {}, on() {}, getActiveTools: () => [],
  } as unknown as ExtensionAPI);
  const render = renderers.get("monitor-result");
  for (const details of [{ deliveries: [], ownerSessionId: "old" }, { result: null }, undefined]) {
    const message = { customType: "monitor-result", content: "Monitor: history\nstatus=failure\nreason=old-report", details };
    for (const expanded of [false, true]) {
      const text = stripVTControlCharacters(render(message, { expanded }, theme).render(100).join("\n"));
      assert.match(text, /failure/);
      if (expanded) assert.match(text, /reason=old-report/);
    }
  }
});
