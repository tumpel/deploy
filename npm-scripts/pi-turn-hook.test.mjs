import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { assembleLayerTree } from "./harness-layer.mjs";

const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
if (!arch) throw new Error(`the Pi turn-hook smoke has no archive for ${process.arch}`);
const work = mkdtempSync(join(tmpdir(), "pi-turn-hook-rpc-"));
const { recipe, tree } = await assembleLayerTree("PiDev", arch, work);
const harness = JSON.parse(readFileSync(join(tree, "tumpel-harness.json"), "utf8"));
const command = harness.command.map((part) =>
  part.startsWith(`${recipe.root}/`) ? join(tree, part.slice(recipe.root.length + 1)) : part,
);
const [pi, ...args] = command;
const requests = [];
let notifyHook;
const hookReady = new Promise((resolve) => {
  notifyHook = resolve;
});
const provider = createServer((request, response) => {
  if (request.method === "POST" && request.url === "/hook-gate") {
    request.resume();
    request.on("end", () => notifyHook(response));
    return;
  }
  if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
    response.writeHead(404).end();
    return;
  }
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    requests.push(JSON.parse(body));
    response.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    const chunk = (delta, finishReason, usage) => ({
      id: "turn-hook-response",
      object: "chat.completion.chunk",
      created: 0,
      model: "turn-hook",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    });
    response.write(`data: ${JSON.stringify(chunk({ role: "assistant", content: "done" }, null))}\n\n`);
    const usage = {
      prompt_tokens: 29,
      completion_tokens: 7,
      total_tokens: 36,
      prompt_tokens_details: { cached_tokens: 13, cache_write_tokens: 5 },
    };
    response.end(`data: ${JSON.stringify(chunk({}, "stop", usage))}\n\ndata: [DONE]\n\n`);
  });
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const address = provider.address();
if (!address || typeof address === "string") throw new Error("the local provider has no TCP port");
const models = {
  providers: {
    "tumpel-test": {
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      api: "openai-completions",
      apiKey: "local",
      models: [
        {
          id: "turn-hook",
          reasoning: false,
          input: ["text"],
          cost: { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 },
          contextWindow: 128_000,
          maxTokens: 1024,
        },
      ],
    },
  },
};

after(() => rmSync(work, { recursive: true, force: true }));
after(() => new Promise((resolve, reject) => provider.close((error) => (error ? reject(error) : resolve()))));

const makeHome = (command) => {
  const home = mkdtempSync(join(work, "home-"));
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify(models));
  return {
    home,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      LANG: "C.UTF-8",
      PI_CACHE_RETENTION: "none",
      PI_SKIP_VERSION_CHECK: "1",
      PI_TELEMETRY: "0",
      TUMPEL_END_OF_TURN_HOOK: command,
    },
  };
};

const startPi = (home, env, watchdogMs = 20_000) => {
  const child = spawn(pi, [...args, "--no-session", "--model", "tumpel-test/turn-hook"], {
    cwd: home,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const records = [];
  let buffered = "";
  let stderr = "";
  let settle;
  const settled = new Promise((resolve) => {
    settle = resolve;
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      const record = JSON.parse(line);
      records.push(record);
      if (record.type === "agent_settled") {
        settle(record);
        child.stdin.end();
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const closed = new Promise((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal, records, stderr }));
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), watchdogMs);
  child.once("close", () => clearTimeout(timer));
  child.stdin.write(`${JSON.stringify({ type: "prompt", message: "say hi" })}\n`);
  return { child, records, settled, closed };
};

test("the packaged Pi hook receives complete usage before agent_settled", async (t) => {
  const reportPath = join(work, "report.json");
  const script = join(work, "record-hook.mjs");
  writeFileSync(
    script,
    `import { readFileSync, writeFileSync } from "node:fs";\nconst stdin = JSON.parse(readFileSync(0, "utf8"));\nconst environment = JSON.parse(process.env.TUMPEL_TURN_USAGE);\nwriteFileSync(process.argv[2], JSON.stringify({ stdin, environment }));\nconst response = await fetch(process.argv[3], { method: "POST" });\nif (!response.ok) throw new Error(\`the hook gate answered \${response.status}\`);\n`,
  );
  const gateUrl = `http://127.0.0.1:${address.port}/hook-gate`;
  const command = `cd ${JSON.stringify(work)} && ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(reportPath)} ${JSON.stringify(gateUrl)}`;
  const { home, env } = makeHome(command);
  const run = startPi(home, env);
  t.after(() => run.child.kill("SIGKILL"));
  const gate = await Promise.race([hookReady, run.closed]);
  if (typeof gate.end !== "function") assert.fail(`Pi exited before the hook gate: ${JSON.stringify(gate)}`);
  t.after(() => {
    if (!gate.writableEnded) gate.end();
  });
  assert.equal(existsSync(reportPath), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    run.records.some((record) => record.type === "agent_settled"),
    false,
  );
  gate.end("released");
  const first = await Promise.race([run.settled, run.closed]);
  if (first.type !== "agent_settled") assert.fail(`Pi exited before agent_settled: ${JSON.stringify(first)}`);
  assert.deepEqual(JSON.parse(readFileSync(reportPath, "utf8")), {
    stdin: { inputTokens: 11, outputTokens: 7, cacheReadTokens: 13, cacheWriteTokens: 5, costUsd: 36 },
    environment: { inputTokens: 11, outputTokens: 7, cacheReadTokens: 13, cacheWriteTokens: 5, costUsd: 36 },
  });
  const result = await run.closed;
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.signal, null);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].stream, true);
});

test("a failed packaged Pi hook prevents agent_settled", async (t) => {
  const { home, env } = makeHome("exit 7");
  const run = startPi(home, env);
  t.after(() => run.child.kill("SIGKILL"));
  const result = await run.closed;
  assert.equal(result.code, 1);
  assert.equal(result.signal, null);
  assert.equal(
    result.records.some((record) => record.type === "agent_settled"),
    false,
  );
  assert.match(result.stderr, /the command exited with status 7/);
});

test("a signal-terminated packaged Pi hook is not a zero exit", async (t) => {
  const { home, env } = makeHome("kill -TERM $$");
  const run = startPi(home, env);
  t.after(() => run.child.kill("SIGKILL"));
  const result = await run.closed;
  assert.equal(result.code, 1);
  assert.equal(result.signal, null);
  assert.equal(
    result.records.some((record) => record.type === "agent_settled"),
    false,
  );
  assert.match(result.stderr, /the command was terminated by SIGTERM/);
});

test("a timed-out packaged Pi hook kills its child and prevents agent_settled", { timeout: 55_000 }, async (t) => {
  const pidPath = join(work, "lingering-child.pid");
  const script = join(work, "lingering-child.mjs");
  writeFileSync(script, "setInterval(() => Date.now(), 1000);\n");
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(script)} & child=$!; printf '%s' "$child" > ${JSON.stringify(pidPath)}; wait "$child"`;
  const { home, env } = makeHome(command);
  const run = startPi(home, env, 45_000);
  t.after(() => {
    run.child.kill("SIGKILL");
    if (!existsSync(pidPath)) return;
    try {
      process.kill(Number(readFileSync(pidPath, "utf8")), "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  });
  const result = await run.closed;
  assert.equal(result.code, 1);
  assert.equal(result.signal, null);
  assert.equal(
    result.records.some((record) => record.type === "agent_settled"),
    false,
  );
  assert.match(result.stderr, /the command did not finish within 30 seconds/);
  const child = Number(readFileSync(pidPath, "utf8"));
  assert.equal(Number.isInteger(child) && child > 0, true);
  assert.throws(
    () => process.kill(child, 0),
    (error) => error.code === "ESRCH",
  );
});
