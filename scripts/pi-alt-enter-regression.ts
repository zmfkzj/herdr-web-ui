/**
 * bun scripts/pi-alt-enter-regression.ts
 * Real Pi with its default keys in a private test runtime. Only the model (a loopback Responses
 * fixture with a dummy key) and the Mac keyboard events are simulated. No user's settings, API
 * credentials, tools, extensions or existing terminals are involved.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../packages/api/live.fixture.ts";
import { keyboard, runtimes } from "./terminal-alt-enter-regression.ts";

const KEY = "fixture-dummy-key";
/** how long a request that must not come gets to show up */
async function expectQuiet(requests: readonly string[], count: number): Promise<void> {
  for (const deadline = Date.now() + 1500; requests.length === count && Date.now() < deadline;) await Bun.sleep(25);
  assert.equal(requests.length, count, "no extra model request");
}

type Item = { type?: unknown; role?: unknown; content?: unknown };
const itemText = (item: Item): string => typeof item.content === "string" ? item.content
  : Array.isArray(item.content) ? item.content.map((part) => typeof (part as { text?: unknown })?.text === "string" ? (part as { text: string }).text : "").join("") : "";
const event = (value: Record<string, unknown>, index: number) => `event: ${String(value["type"])}\ndata: ${JSON.stringify({ ...value, sequence_number: index })}\n\n`;

/**
 * The model: answers the newest user message with "answered <message>", streamed. A message named
 * by `hold` gets its first words at once and the rest only when `release` is called, so pi is
 * answering meanwhile. `requests` lists the newest user message of every request, in order.
 */
function heldModel() {
  const requests: string[] = [];
  const gates = new Map<string, { opened: Promise<void>; open: () => void }>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/responses")) return Response.json({ error: { message: "not served" } }, { status: 404 });
      if (request.headers.get("authorization") !== `Bearer ${KEY}`) return Response.json({ error: { message: "unknown key" } }, { status: 401 });
      const body = await request.json() as { input?: Item[] };
      const users = (Array.isArray(body.input) ? body.input : []).filter((item) => item.role === "user");
      const text = users.length > 0 ? itemText(users.at(-1)!).trim() : "";
      requests.push(text);
      const id = `resp_fixture_${requests.length}`;
      const response = { id, object: "response", status: "in_progress", output: [] as unknown[] };
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
      const gate = gates.get(text);
      // a held answer starts with "holding" at once, so the screen tells that pi is answering
      const answer = `${gate ? "holding " : ""}answered ${text.replace(/\s+/g, " ")}`;
      const message = { type: "message", id: `msg_${id}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: answer, annotations: [] }] };
      const stream = new ReadableStream<string>({
        async start(controller) {
          let index = 0;
          const send = (value: Record<string, unknown>) => controller.enqueue(event(value, index++));
          const delta = (text: string) => send({ type: "response.output_text.delta", output_index: 0, item_id: message.id, content_index: 0, delta: text });
          send({ type: "response.created", response });
          send({ type: "response.output_item.added", output_index: 0, item: { ...message, status: "in_progress", content: [] } });
          if (gate) {
            delta("holding ");
            await gate.opened;
            delta(answer.slice("holding ".length));
          } else delta(answer);
          send({ type: "response.output_item.done", output_index: 0, item: message });
          send({ type: "response.completed", response: { ...response, status: "completed", output: [message], usage } });
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    requests,
    hold(text: string) { let open!: () => void; const opened = new Promise<void>((done) => { open = done; }); gates.set(text, { opened, open }); },
    release(text: string) { gates.get(text)?.open(); },
    stop: () => server.stop(true),
  };
}

const pi = Bun.which("pi");
if (!pi) throw new Error("This regression needs Pi on PATH");
for (const { name, start } of runtimes()) {
  await using live = await start();
  const model = heldModel(), agentDir = join(live.root, "agent");
  try {
    mkdirSync(agentDir);
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { "fixture-responses": {
      baseUrl: model.url, api: "openai-responses", apiKey: KEY,
      models: [{ id: "fixture-alt-enter", name: "Fixture Alt+Enter", input: ["text"], contextWindow: 200_000, maxTokens: 8192 }],
    } } }));
    writeFileSync(join(agentDir, "settings.json"), "{}");
    const pane = await live.open(live.root, ["env", `PI_CODING_AGENT_DIR=${agentDir}`, "PI_OFFLINE=1", pi,
      "--offline", "--no-extensions", "--no-tools", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates",
      "--provider", "fixture-responses", "--model", "fixture-alt-enter"]);
    // Use the id the real runtime found, not the executable's name or the title Pi shares with other agents.
    const agent = await until(async () => (await live.runtime.read()).panes.find(({ id }) => id === pane)?.agent?.id);
    assert.equal(agent, "pi");
    await using keys = await keyboard(live, pane, "MacIntel", () => agent);
    await keys.shows("fixture-alt-enter");
    const idle = "idle-alt-enter", first = "first-turn", follow = "follow-up";
    await keys.type(idle);
    await keys.press("Alt+Enter", ["\x1b[13;3u"]);
    await keys.shows(`answered ${idle}`);
    assert.deepEqual(model.requests, [idle]);

    model.hold(first);
    await keys.type(first);
    await keys.press("Enter", ["\r"]);
    await keys.shows("holding");
    await keys.type(follow);
    await keys.press("Alt+Enter", ["\x1b[13;3u"]);
    await keys.shows(`Follow-up: ${follow}`);
    await expectQuiet(model.requests, 2);
    assert.deepEqual(model.requests, [idle, first], "the follow-up waits for the answer");
    model.release(first);
    await keys.shows(`answered ${follow}`);
    assert.deepEqual(model.requests, [idle, first, follow]);

    await keys.type("line-one");
    await keys.press("Shift+Enter", ["\x1b\r"]);
    await keys.type("line-two");
    await keys.press("Enter", ["\r"]);
    await keys.shows("answered line-one line-two");
    await expectQuiet(model.requests, 4);
    assert.deepEqual(model.requests, [idle, first, follow, "line-one\nline-two"], "once each, in order");
    const evidence = process.env["PI_ALT_ENTER_EVIDENCE_DIR"];
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      writeFileSync(join(evidence, `${name}.json`), JSON.stringify({ agent, requests: model.requests }, null, 2));
    }
    console.log(`PASS ${name}: Option+Enter submitted once, queued one follow-up while Pi answered; Shift+Enter broke the line`);
  } finally {
    await model.stop();
  }
}
