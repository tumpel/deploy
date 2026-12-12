import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import worker from "../packages/infra-worker/src/index.ts";

const BEARER = "proof-model-0123456789abcdef0123456789abcdef";
const DIGEST = createHash("sha256").update(BEARER).digest("hex").slice(0, 12);

const ask = (body, bearer = BEARER) =>
  worker.fetch(
    new Request("https://proof-model.dev.tumpel.dev/proof-model/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

test("a bearer without the proof shape answers 401 and never quotes it", async () => {
  const answered = await ask({ messages: [{ role: "user", content: "hi" }] }, "proof-invalid-0123");
  assert.equal(answered.status, 401);
  assert.doesNotMatch(await answered.text(), /proof-invalid-0123/);
});

test("a streamed reply quotes the first and last prompt and the bearer digest, skipping tagged notes", async () => {
  const answered = await ask({
    model: "mistral-medium-3.5",
    stream: true,
    messages: [
      { role: "system", content: "You are Vibe." },
      { role: "user", content: "<context>repository notes</context>" },
      { role: "user", content: [{ type: "text", text: "first prompt" }] },
      { role: "assistant", content: "earlier reply" },
      { role: "user", content: "second prompt" },
    ],
  });
  assert.equal(answered.headers.get("content-type"), "text/event-stream");
  const events = (await answered.text()).split("\n\n").filter(Boolean);
  assert.equal(events.at(-1), "data: [DONE]");
  const reply = events
    .slice(0, -1)
    .map((event) => JSON.parse(event.slice("data: ".length)))
    .flatMap((chunk) => chunk.choices.map((choice) => choice.delta.content ?? ""))
    .join("");
  assert.equal(reply, `proof-model first=[first prompt] last=[second prompt] key=[${DIGEST}]`);
});

test("any other request still answers 204", async () => {
  const answered = await worker.fetch(new Request("https://infra.dev.tumpel.dev/anything"));
  assert.equal(answered.status, 204);
});
