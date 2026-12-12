const PROOF_MODEL_PATH = "/proof-model/v1/chat/completions";
const PROOF_BEARER = /^Bearer (proof-model-[0-9a-f]{32})$/;

type ChatMessage = { role?: unknown; content?: unknown };

const isChatRequest = (value: unknown): value is { messages: ChatMessage[]; stream?: unknown; model?: unknown } =>
  typeof value === "object" && value !== null && Array.isArray((value as { messages?: unknown }).messages);

const isTextPart = (part: unknown): part is { text: string } =>
  typeof part === "object" && part !== null && typeof (part as { text?: unknown }).text === "string";

const text = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: unknown) => (isTextPart(part) ? part.text : "")).join(" ");
};

const prompts = (messages: ChatMessage[]): string[] =>
  messages
    .filter((message) => message.role === "user")
    .map((message) => text(message.content).trim())
    .filter((prompt) => prompt !== "" && !prompt.startsWith("<"));

const keyDigest = async (bearer: string): Promise<string> => {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bearer));
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
};

const sse = (payloads: unknown[]): string =>
  `${payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join("")}data: [DONE]\n\n`;

const proofModel = async (request: Request): Promise<Response> => {
  const bearer = PROOF_BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!bearer) {
    return Response.json(
      { error: { message: "The proof model takes only a bearer of the form proof-model-<32 hex>." } },
      { status: 401 },
    );
  }
  const body: unknown = await request.json().catch(() => null);
  if (!isChatRequest(body)) {
    return Response.json(
      { error: { message: "Send a chat completion request with a messages list." } },
      { status: 400 },
    );
  }
  const heard = prompts(body.messages);
  const reply = `proof-model first=[${heard.at(0) ?? ""}] last=[${heard.at(-1) ?? ""}] key=[${await keyDigest(bearer)}]`;
  const base = {
    id: `chatcmpl-proof-${crypto.randomUUID()}`,
    created: Math.floor(Date.now() / 1000),
    model: typeof body.model === "string" ? body.model : "proof-model",
  };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  if (body.stream !== true) {
    return Response.json({
      ...base,
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
      usage,
    });
  }
  const chunk = { ...base, object: "chat.completion.chunk" };
  return new Response(
    sse([
      { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] },
      { ...chunk, choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { ...chunk, choices: [], usage },
    ]),
    { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
  );
};

export default {
  fetch: (request: Request): Promise<Response> | Response => {
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && path === PROOF_MODEL_PATH) return proofModel(request);
    return new Response(null, { status: 204 });
  },
};
