import { writeSync } from "node:fs";

const HOOK_VARIABLE = "TUMPEL_END_OF_TURN_HOOK";
const USAGE_VARIABLE = "TUMPEL_TURN_USAGE";
const HOOK_TIMEOUT_MS = 30_000;
const HOOK_MAX_BUFFER = 64 * 1024;

const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

export const createTurnUsage = () => {
  let usage = emptyUsage();
  return {
    add(message) {
      if (message.role !== "assistant") return;
      usage.input += message.usage.input;
      usage.output += message.usage.output;
      usage.cacheRead += message.usage.cacheRead;
      usage.cacheWrite += message.usage.cacheWrite;
      usage.cost += message.usage.cost.total;
    },
    reset() {
      usage = emptyUsage();
    },
    take() {
      const taken = usage;
      usage = emptyUsage();
      return taken;
    },
  };
};

const quoted = (value) => `'${value.replaceAll("'", `'"'"'`)}'`;

export const hookCommand = (command, usage) => {
  const report = JSON.stringify({
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    costUsd: usage.cost,
  });
  return `export ${USAGE_VARIABLE}=${quoted(report)}; printf '%s' "$${USAGE_VARIABLE}" | ${command}`;
};

const fail = (message) => {
  writeSync(
    2,
    `Pi end-of-turn hook failed: ${message}\nFix the command in ${HOOK_VARIABLE}, then send the turn again.\n`,
  );
  process.exit(1);
};

export default function (pi) {
  const turn = createTurnUsage();
  pi.on("session_start", () => turn.reset());
  pi.on("message_end", (event) => turn.add(event.message));
  pi.on("agent_settled", async () => {
    const usage = turn.take();
    const command = process.env[HOOK_VARIABLE];
    if (command === undefined || command.trim() === "") return;
    const result = await pi
      .exec("/bin/sh", ["-c", hookCommand(command, usage)], {
        timeout: HOOK_TIMEOUT_MS,
        maxBuffer: HOOK_MAX_BUFFER,
      })
      .catch((error) => {
        fail(`the command could not run: ${error instanceof Error ? error.message : String(error)}`);
      });
    if (result.code === 0 && !result.killed && !result.truncated) return;
    const reason = result.truncated
      ? "the command produced more than 64 KiB of output"
      : result.killed
        ? "the command did not finish within 30 seconds"
        : `the command exited with status ${result.code}`;
    const output = (result.stderr.trim() || result.stdout.trim()).slice(-4096);
    fail(`${reason}${output ? `: ${output}` : ""}`);
  });
}
