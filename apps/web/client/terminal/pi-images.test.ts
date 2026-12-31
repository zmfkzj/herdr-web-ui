import { expect, test } from "bun:test";
import { piPictures } from "./pi-images.ts";
import { visualMachine, visualScope } from "../pi-visual/scope.ts";
import type { PcView } from "../pc.ts";

const pane = "w1:p1";
const pictures = (address: string, own = pane) => {
  const machineId = visualMachine(address, true);
  if (!machineId) return null;
  const current = { kind: "pane", id: pane, own, title: "Pi", folder: "/", status: "working", agent: { id: "pi", name: "Pi" } } as const;
  const pc = { address, id: machineId === "local" ? null : machineId, connection: "live", entities: new Map<string, unknown>([["pc", { kind: "pc" }], [`pane:${pane}`, current]]) } as unknown as PcView;
  const scope = visualScope(pc, current, true);
  return scope && piPictures(scope, async () => { throw new Error("unexpected request"); });
};

test("only this PC or one encoded PC hop can supply a terminal picture", () => {
  expect(pictures("")?.machine).toBe("local");
  expect(pictures("/pc/pc%202")?.machine).toBe("pc 2");
  const id = "af".repeat(16);
  expect(pictures(`/pc/${id}`)?.machine).toBe(id);
  for (const bad of ["/pc/one/pc/two", "/pc/", "/pc/local", "/pc/%6cocal", "/pc/%", "/pc/..", "/pc/%2Fpc%2Fa", "/pc/a%5Cb", "//host", "local"]) expect(pictures(bad)).toBeNull();
  expect(pictures("/pc/a", "w2:p2")?.paneId).toBe("w2:p2");
});

test("open preserves the exact owner, provider ref, and bound URL even for a pasted file", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
  const events = new EventTarget(), received: unknown[] = [];
  events.addEventListener("ovis-pi-image", (event) => received.push((event as CustomEvent).detail));
  Object.defineProperty(globalThis, "window", { value: events, configurable: true });
  try {
    for (const address of ["", "/pc/pc%202"]) {
      for (const [ref, type, name] of [["pi:call_E2E|fc_(x)*!'+/=:0", "image/jpeg", "image.jpg"], ["file:/home/u/붙여넣기 #1.png", "image/png", "붙여넣기 #1.png"], ["file:C:\\Pi\\test.webp", "image/webp", "test.webp"]] as const) {
        const own = "w2:p2";
        const src = `/api${address ? "/machines/pc%202" : ""}/pane/conversation/image?${new URLSearchParams({ pane_id: own, ref, session: "here", digest: "ab".repeat(16) })}`;
        pictures(address, own)!.open({ ref, type, src });
        expect(received.shift()).toEqual({ address, pane, ref, type, src, name });
      }
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, "window", saved);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
