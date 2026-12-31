// MachineManager may show what another PC offers but may never invoke that PC's release installer.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine, MachineEvent, PcUpdateOffer } from "../../../../packages/protocol/machines.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import { MachineManager } from "./machines.ts";
import { within } from "./machines.test-helpers.ts";
import { PcUpdateRefused, type Runtime } from "./machines-parts.ts";
import { FORK_UPDATE_ONLY } from "./pc-update.ts";

const R = (c: string) => c.repeat(40);
const OWN_URL = "http://own.invalid";

type Inside = {
  machines: Map<string, Runtime>; stopped: boolean;
  runtime(machine: Machine): Runtime; updateOffer(runtime: Runtime): PcUpdateOffer | null; watchOwnOffer(runtime: Runtime, generation: number): void;
  updateOwn(runtime: Runtime, shown?: string): string;
};

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  // every cleanup runs, so a fixture whose folder cannot be removed still has its shared mocks restored
  const failures: unknown[] = [];
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { await cleanup(); } catch (error) { failures.push(error); }
  }
  if (failures.length > 0) throw new AggregateError(failures, "a fixture's cleanup failed");
});
function restored<T extends { mockRestore(): void }>(spy: T): T { cleanups.push(() => spy.mockRestore()); return spy; }

const offered = (over: Partial<PcUpdateOffer> = {}): PcUpdateOffer => ({ how: "own", current_version: "0.5.8", latest_version: "0.5.9", updatable: false, reason: FORK_UPDATE_ONLY, ...over });

function fixture(options: ConstructorParameters<typeof MachineManager>[4] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-updates-pin-"));
  // a local read that never ends: no refresh of this PC's own panes emits during a pin
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, () => new Promise(() => {}), options);
  const inside = manager as unknown as Inside;
  const events: MachineEvent[] = [];
  manager.subscribe((event) => events.push(event), { internal: true });
  events.length = 0;
  cleanups.push(async () => { await manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const add = (id: string, machine: Partial<Machine>, extra: Partial<Runtime> = {}): Runtime => {
    const runtime = inside.runtime({ id, name: id, enabled: true, state: "disconnected", error: null, snapshot: null, kind: "address", address: `https://${id}.invalid:7317`, ...machine });
    Object.assign(runtime, extra);
    inside.machines.set(id, runtime);
    return runtime;
  };
  return { dir, manager, inside, events, add };
}

describe("updateOffer: what each PC is offered", () => {
  it("offers nothing for a disabled or disconnected PC, a herdr-core machine or one with nothing to update, and a connected PC its own Ovis's offer", () => {
    const { manager, inside, add } = fixture();
    const off = add("off", { enabled: false, state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    const away = add("away", {}, { ownOffer: offered() });
    const core = add("core", { kind: "hc", state: "connected" }, { ownOffer: offered() });
    const bare = add("bare", { state: "connected" });
    const lab = add("lab", { state: "connected" }, { ownOffer: offered(), offerRevision: R("a") });
    const unnamed = add("unnamed", { state: "connected" }, { ownOffer: offered() });
    for (const runtime of [off, away, core, bare]) expect(inside.updateOffer(runtime), runtime.machine.id).toBeNull();
    expect(inside.updateOffer(lab)).toEqual({ ...offered(), revision: R("a") });
    expect(inside.updateOffer(unnamed)).toEqual({ ...offered(), revision: null });
    const listed = manager.list();
    expect(listed.find((m) => m.id === "lab")?.ovis_update).toEqual({ ...offered(), revision: R("a") });
    expect(listed.find((m) => m.id === "core")?.ovis_update).toBeUndefined();
  });
});

describe("watchOwnOffer: the offer a PC's own Ovis makes", () => {
  type Asked = { url: string; auth: string | null };
  function ownStatus(answer: () => Response | Promise<Response>) {
    const asked: Asked[] = [];
    const state = { answer };
    restored(spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL, init?: RequestInit) => {
      asked.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
      return state.answer();
    }) as unknown as typeof fetch));
    return { asked, state };
  }
  /** each end of a read (its offerReading cleared): what follows it in that read runs before the pin goes on */
  function reads(runtime: Runtime): (count: number) => Promise<void> {
    let value: number | undefined, ended = 0;
    const waiting: { count: number; resolve(): void }[] = [];
    Object.defineProperty(runtime, "offerReading", { configurable: true, enumerable: true, get: () => value, set: (next: number | undefined) => {
      value = next;
      if (next !== undefined) return;
      ended += 1;
      for (const waiter of waiting.splice(0)) if (ended >= waiter.count) waiter.resolve(); else waiting.push(waiter);
    } });
    return (count) => ended >= count ? Promise.resolve() : within(new Promise<void>((resolve) => waiting.push({ count, resolve })), `read ${count} did not end`);
  }
  const status = (over: Record<string, unknown> = {}) => Response.json({ phase: "idle", available: true, managed: true, revision_bound_install: true, latest_revision: R("a"), latest_version: "0.5.9", current_version: "0.5.8", ...over });

  it("reads an address PC's offer through its connection with its token, tells it once, and again only when it changes", async () => {
    const { asked, state } = ownStatus(() => status());
    const { inside, events, add } = fixture({ ownUpdate: { offerMs: 5 } });
    const runtime = add("address", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    const ended = reads(runtime);
    inside.watchOwnOffer(runtime, runtime.generation);
    await ended(1);
    expect(asked[0]).toEqual({ url: `${OWN_URL}/api/updates`, auth: "Bearer tok" });
    expect(runtime.ownOffer).toEqual(offered());
    expect(runtime.offerRevision).toBe(R("a"));
    expect(events).toHaveLength(1);
    await ended(2);
    expect(events).toHaveLength(1);
    state.answer = () => status({ available: false });
    await ended(asked.length + 1);
    expect(runtime.ownOffer).toBeNull();
    expect(runtime.offerRevision).toBeUndefined();
    expect(events).toHaveLength(2);
    clearInterval(runtime.offerTimer);
  });

  it("drops an answer read for an older connection of the PC", async () => {
    const answer = Promise.withResolvers<Response>();
    const { asked } = ownStatus(() => answer.promise);
    const { inside, events, add } = fixture();
    const runtime = add("address", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    const ended = reads(runtime);
    inside.watchOwnOffer(runtime, runtime.generation);
    expect(asked).toHaveLength(1);
    runtime.generation += 1;
    answer.resolve(status());
    await ended(1);
    expect(runtime.ownOffer).toBeUndefined();
    expect(runtime.offerRevision).toBeUndefined();
    expect(events).toHaveLength(0);
    clearInterval(runtime.offerTimer);
  });

  it("starts no second read while one for this connection runs, and none without a connection or once stopping", async () => {
    const { asked } = ownStatus(() => status());
    const { inside, add } = fixture();
    const busy = add("busy", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    busy.offerReading = busy.generation;
    inside.watchOwnOffer(busy, busy.generation);
    const away = add("away", { state: "connected" });
    inside.watchOwnOffer(away, away.generation);
    expect(asked).toHaveLength(0);
    expect(busy.offerTimer).toBeDefined();
    clearInterval(busy.offerTimer); clearInterval(away.offerTimer);
    inside.stopped = true;
    const late = add("late", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    inside.watchOwnOffer(late, late.generation);
    inside.stopped = false;
    expect(asked).toHaveLength(0);
    clearInterval(late.offerTimer);
  });

  it("reads none of a herdr-core machine, whose server is this app's own", async () => {
    const { asked } = ownStatus(() => status());
    const { inside, add } = fixture();
    const core = add("core", { kind: "hc", state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" } });
    inside.watchOwnOffer(core, core.generation);
    expect(asked).toHaveLength(0);
    expect(core.offerTimer).toBeUndefined();
  });

  it("takes an Ovis that does not answer as offering nothing", async () => {
    ownStatus(() => { throw new Error("connection reset"); });
    const { inside, events, add } = fixture();
    const runtime = add("address", { state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" }, ownOffer: offered(), offerRevision: R("a") });
    const ended = reads(runtime);
    inside.watchOwnOffer(runtime, runtime.generation);
    await ended(1);
    expect(runtime.ownOffer).toBeNull();
    expect(runtime.offerRevision).toBeUndefined();
    expect(events).toHaveLength(1);
    clearInterval(runtime.offerTimer);
  });
});

describe("update: the Update tap on one PC", () => {
  function tapped() {
    const f = fixture();
    const own = restored(spyOn(f.inside, "updateOwn").mockImplementation(() => "own-1"));
    return { ...f, own };
  }
  const refusal = (run: () => unknown): Error => { try { run(); } catch (error) { return error as Error; } throw new Error("not refused"); };

  it("refuses a PC already updating, with nothing started", () => {
    const { manager, add, own } = tapped();
    add("own", { state: "connected" }, { ownOffer: offered(), ownJob: { id: "o", abort: new AbortController() } });
    const error = refusal(() => manager.update("own"));
    expect(error).toBeInstanceOf(PcUpdateRefused);
    expect(error.message).toBe("This PC is already updating.");
    expect(() => manager.update("missing")).toThrow("PC not found");
    expect(own).not.toHaveBeenCalled();
  });

  for (const kind of ["ssh", "address"] as const) {
    it(`blocks ${kind} updates even for a stale actionable offer or a revision supplied by the client`, () => {
      const { manager, inside, add, own } = tapped();
      const stale = offered({ updatable: true, reason: null });
      const lab = add("lab", { kind, state: "connected" }, { ownOffer: stale, offerRevision: R("a") });
      expect(inside.updateOffer(lab)).toEqual({ ...offered(), revision: R("a") });
      for (const revision of [undefined, R("a"), R("b")]) {
        const error = refusal(() => manager.update("lab", revision));
        expect(error).toBeInstanceOf(PcUpdateRefused);
        expect(error.message).toBe(FORK_UPDATE_ONLY);
      }
      lab.ownOffer = null;
      expect(() => manager.update("lab")).toThrow("bun run build:remote");
      expect(own).not.toHaveBeenCalled();
    });
  }
});

describe("cancelUpdate", () => {
  it("stops the PC's own update, and says where there is none", () => {
    const { manager, add } = fixture();
    const own = add("own", {}, { ownJob: { id: "o", abort: new AbortController() } });
    add("plain", {});
    expect(() => manager.cancelUpdate("missing")).toThrow("PC not found");
    expect(manager.cancelUpdate("own")).toBe(true);
    expect(own.ownJob).toMatchObject({ asked: true });
    expect(own.ownJob!.abort.signal.aborted).toBe(true);
    expect(manager.cancelUpdate("plain")).toBe(false);
  });
});

it("refuses even a direct updateOwn without invoking a peer's update, check or install endpoint", () => {
  const { inside, add } = fixture();
  const requests = restored(spyOn(globalThis, "fetch").mockImplementation((async () => { throw new Error("unexpected request"); }) as unknown as typeof fetch));
  for (const kind of ["address", "ssh"] as const) {
    const runtime = add(kind, { kind, state: "connected" }, { endpoint: { url: OWN_URL, token: "tok" }, ownOffer: offered({ updatable: true, reason: null }), offerRevision: R("a") });
    expect(() => inside.updateOwn(runtime, R("a"))).toThrow(FORK_UPDATE_ONLY);
    expect(runtime.ownJob).toBeUndefined();
  }
  expect(requests).not.toHaveBeenCalled();
});
