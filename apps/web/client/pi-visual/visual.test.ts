import { expect, it } from "bun:test";
import { feedbackText, openReview, reviewInput, sourceFromImage, visualUrl } from "./api.ts";
import { belongs, visualMachine, visualScope } from "./scope.ts";
import type { Pane } from "../../../../packages/wire/v1-first.ts";
import type { PcView } from "../pc.ts";
import type { ImageReviewDocument } from "../../../../packages/protocol/pi-visual.ts";
it("does not interpret an arbitrary URL as a server image",()=>{
  expect(sourceFromImage("/api/pane/conversation/image?pane_id=p1&ref=img","local","p1","https://local")).toEqual({kind:"conversation",ref:"img"});
  expect(sourceFromImage("/api/fs/file?pane_id=p1&path=%2Fimage.png","local","p1","https://local")).toEqual({kind:"file",path:"/image.png"});
  expect(()=>sourceFromImage("https://evil/api/fs/file?pane_id=p1&path=a","local","p1","https://local")).toThrow();
  expect(()=>sourceFromImage("/api/fs/file?pane_id=p2&path=a","local","p1","https://local")).toThrow();
  expect(visualUrl("remote a","p1","workers")).toContain("/api/machines/remote%20a/");
});
it("feedback keeps image version, annotation numbers and normalized regions",()=>{
  const notes=[{id:"a",x:0,y:0,width:0.1,height:0.2,text:"done",resolved:true},{id:"b",x:0.5,y:0.5,width:0,height:0,text:"fix here",resolved:false}];
  const doc:ImageReviewDocument={id:"a".repeat(64),session:"s",revision:1,name:"image.png",mime:"image/png",updated:0,annotations:notes};
  const feedback=feedbackText(doc,"/folder with spaces/review.png",notes,"Review");expect(feedback).toContain('"/folder with spaces/review.png"');expect(feedback).toContain("2. [x,y,w,h normalized: 0.5000");expect(feedback).not.toContain("done");expect(feedback).toContain(doc.id);
});

const origin = "https://host", address = "/pc/other%20PC";
const pane: Pane = { kind: "pane", id: "w1:p1", own: "w2:p2", term: "t1", title: "Pi", agent: { id: "pi", name: "Pi" }, folder: "/work", status: "idle" };
const pc: PcView = {
  id: "other PC", address, name: "PC", connection: "live", brief: false, seen: 0, watch: false,
  entities: new Map<string, Pane | { kind: "pc"; run: string }>([[`pane:${pane.id}`, pane], ["pc", { kind: "pc", run: "first" }]]) as PcView["entities"],
};
const scope = visualScope(pc, pane, true)!;

it("rejects a hosted shell, a second hop, aliases of the serving PC, and non-interactive or unrelated panes", () => {
  expect(visualMachine("", true)).toBe("local");
  expect(visualMachine(address, true)).toBe("other PC");
  for (const bad of ["/pc/one/pc/two", "/pc/", "/pc/local", "/pc/%6cocal", "/pc/%", "/pc/..", "/pc/%2Fpc%2Fa", "/pc/a%5Cb", "//host", "local"]) expect(visualMachine(bad, true)).toBeNull();
  expect(visualScope(pc, pane, false)).toBeNull();
  for (const bad of [{ watch: true }, { id: "different" }, { connection: "lost" }, { way: "hc" }, { cut: true } ] as const) expect(visualScope({ ...pc, ...bad }, pane, true)).toBeNull();
  expect(visualScope(pc, { ...pane, agent: { id: "omp", name: "Oh My Pi" } }, true)).toBeNull();
  expect(belongs(scope, { address, pane: pane.id })).toBe(true);
  expect(belongs(scope, { address: "", pane: pane.id })).toBe(false);
  expect(belongs(scope, { address, pane: pane.own! })).toBe(false);
  expect(visualUrl(scope.machineId, scope.paneId, "workers")).toBe("/api/machines/other%20PC/pane/pi-visual/workers?pane_id=w2%3Ap2");
});

const digest = "ab".repeat(16);
const terminal = (ref: string) => `/api/machines/other%20PC/pane/conversation/image?${new URLSearchParams({ pane_id: scope.paneId, session: "pi-session", digest, ref })}`;
const chat = `${address}/v1/panes/w1%3Ap1/chat/120.2/0?conversation=here`;
it("matches the active slide to this PC, preserving the session and image digest of terminal markers", () => {
  const ref = "pi:call|1:2:0", file = "file:/work/a b.png";
  expect(reviewInput(terminal(ref), scope, origin)).toEqual({ source: { kind: "conversation", ref }, sessionId: "pi-session", digest });
  expect(reviewInput(terminal(file), scope, origin)).toEqual({ source: { kind: "file", path: "/work/a b.png" }, sessionId: "pi-session", digest });
  expect(reviewInput(chat, scope, origin)).toEqual({ chat });
  const path = `${address}/v1/files?pane=w1%3Ap1&path=%2Fwork%2Fhere.png`;
  expect(reviewInput(path, scope, origin)).toEqual({ source: { kind: "file", path: "/work/here.png" } });
  for (const src of [chat + "&helper=other", chat.replace("w1", "w2"), chat.slice(address.length), path + "&pane=p3", path.replace(".png", ".svg"), terminal(file).replace(digest, ""), terminal(file).replace("w2", "w1"), terminal(file) + "&ref=else", terminal("file:/x/../y"), "https://other" + path, "data:image/png;base64,AA=="]) expect(reviewInput(src, scope, origin)).toBeNull();
});

it("reads the conversation-scoped v1 image anew, transfers the exact bytes on the owning PC, and stops on identity changes", async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "location"), web = globalThis.fetch;
  const requests: string[] = [], bodies: unknown[] = [];
  let session = "s", sessionId = "pi-session", id = digest.repeat(2);
  Object.defineProperty(globalThis, "location", { value: { origin }, configurable: true });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push(url);
    if (typeof init?.body === "string") bodies.push(JSON.parse(init.body));
    if (url === chat) {
      expect(init?.cache).toBe("no-store");
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    }
    if (url.endsWith("/pane/image")) return Response.json({ path: "/owned/paste.png" });
    if (url.includes("/workers?")) return Response.json({ session: url.includes("session=") ? session : "s", sessionId });
    if (url.includes("/review/open?")) return Response.json({ id, session });
    throw new Error(`Unexpected request: ${url}`);
  }) as unknown as typeof fetch;
  const open = (src: string) => openReview(scope, { src, name: "test" }, new AbortController().signal);
  try {
    await open(chat);
    expect(bodies).toEqual([{ pane_id: "w2:p2", content_type: "image/png", data_base64: "AQID", name: "pi-image.png" }, { source: { kind: "file", path: "/owned/paste.png" }, name: "test", session: "s" }]);
    expect(requests.every((url) => url === chat || url.startsWith("/api/machines/other%20PC/pane/"))).toBe(true);
    session = "new";
    await expect(open(chat)).rejects.toThrow("session changed");
    expect(bodies.length).toBe(2);
    session = "s"; sessionId = "not-this-pane";
    await expect(open(terminal("pi:test:0"))).rejects.toThrow("session changed");
    expect(bodies.length).toBe(2);
    sessionId = "pi-session"; id = "00".repeat(32);
    await expect(open(terminal("pi:test:0"))).rejects.toThrow("session changed");
  } finally {
    globalThis.fetch = web;
    if (before) Object.defineProperty(globalThis, "location", before); else Reflect.deleteProperty(globalThis, "location");
  }
});

it("hands feedback only to the same live unsent draft, preserving intervening text, files and picture labels", async () => {
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (name: string) => values.get(name) ?? (/^ovis:(pane-lifetime|next-runtime):/.test(name) ? "first" : null),
    setItem: (name: string, value: string) => values.set(name, value), removeItem: (name: string) => values.delete(name),
  };
  const browser = { window: new EventTarget(), matchMedia: () => ({ matches: false }), localStorage };
  const before = Object.keys(browser).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [key, value] of Object.entries(browser)) Object.defineProperty(globalThis, key, { configurable: true, value });
  try {
    const { Drafts } = await import("../drafts.ts"), { feedbackFor } = await import("./feedback.ts");
    const drafts = await Drafts.open(), key = `${address}|${pane.id}`, place = { pc, scope, blocked: false };
    drafts.follow([pc]);
    const append = feedbackFor(place);
    const file = new File(["test"], "test.txt"), pictured = new File(["test"], "preview.png");
    drafts.write(key, { text: "Keep [Image #1]", files: [file], pictures: new Map([[1, pictured]]) });
    append(place, "Feedback");
    expect(drafts.of(key).text).toBe("Keep [Image #1]\n\nFeedback");
    expect(drafts.of(key).files[0]).toBe(file);
    expect(drafts.of(key).pictures?.get(1)).toBe(pictured);
    expect(drafts.reveal.has(drafts.of(key))).toBe(true);
    expect(drafts.of(`|${pane.id}`).text).toBe("");
    expect(drafts.of(`${address}|${pane.own}`).text).toBe("");
    expect(drafts.of(`${key}|line`).text).toBe("");
    expect(() => append({ ...place, blocked: true }, "not now")).toThrow("not available");
    expect(() => append(place, "x".repeat(20_000))).toThrow("Too long");
    drafts.write(key, { text: "!do not run", files: [] });
    expect(() => append(place, "not a command")).toThrow("not available");
    drafts.write(key, { text: "same id", files: [] });
    drafts.follow([{ ...pc, watch: true }]);
    expect(() => append(place, "previous role")).toThrow("not available");
    expect(drafts.of(key).text).toBe("same id");
    await drafts.saved();
  } finally {
    for (const [key, was] of before) if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key);
  }
});
