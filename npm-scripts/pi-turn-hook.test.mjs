import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createTurnUsage, hookCommand } from "./pi-turn-hook.mjs";

const exec = promisify(execFile);

test("settled usage sums every assistant response and starts the next turn empty", () => {
  const turn = createTurnUsage();
  turn.add({ role: "user" });
  turn.add({
    role: "assistant",
    usage: { input: 10, output: 2, cacheRead: 30, cacheWrite: 4, cost: { total: 0.125 } },
  });
  turn.add({
    role: "assistant",
    usage: { input: 5, output: 3, cacheRead: 20, cacheWrite: 6, cost: { total: 0.25 } },
  });
  assert.deepEqual(turn.take(), { input: 15, output: 5, cacheRead: 50, cacheWrite: 10, cost: 0.375 });
  assert.deepEqual(turn.take(), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
});

test("the hook receives the same complete usage report on stdin and in its environment", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pi-turn-hook-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = join(directory, "hook.mjs");
  const output = join(directory, "report.json");
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";\nlet input = "";\nfor await (const chunk of process.stdin) input += chunk;\nwriteFileSync(process.argv[2], JSON.stringify({ stdin: JSON.parse(input), environment: JSON.parse(process.env.TUMPEL_TURN_USAGE) }));\n`,
  );
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(output)}`;
  await exec("/bin/sh", [
    "-c",
    hookCommand(command, { input: 11, output: 7, cacheRead: 13, cacheWrite: 5, cost: 0.0625 }),
  ]);
  const report = {
    inputTokens: 11,
    outputTokens: 7,
    cacheReadTokens: 13,
    cacheWriteTokens: 5,
    costUsd: 0.0625,
  };
  assert.deepEqual(JSON.parse(readFileSync(output, "utf8")), { stdin: report, environment: report });
});

test("the hook command returns the configured command's failure status", async () => {
  await assert.rejects(
    exec("/bin/sh", ["-c", hookCommand("exit 7", { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 5 })]),
    (error) => error.code === 7,
  );
});
