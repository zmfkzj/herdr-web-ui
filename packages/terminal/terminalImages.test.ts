import { afterEach, describe, expect, it } from "bun:test";

import { testTerminal, type TestTerminal } from "./ghostty/testTerminal.test-support.ts";
import { hyperlinkProvider } from "./ghostty/hyperlinks.ts";
import { fileUriPath } from "../protocol/fileUri.ts";
import { isWebLink } from "../protocol/terminal-links.ts";
import type { ScreenLine } from "./terminalScreen.ts";
import { IMAGE_LIMITS, imageDimensions, MAX_MARKER_CELLS, screenMarkers, TerminalImageLayer, TerminalImageLoader, terminalImageSource, watchPiImages } from "./terminalImages.ts";

const DIGEST = "0123456789abcdef0123456789abcdef";
const SESSION = "0190abcd-0000-7000-8000-000000000001";
/** The extension's value encoding: encodeURIComponent, plus RFC 3986's `!'()*` (it leaves those raw). */
const rfc3986 = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const uri = (y: number, ref = "pi:call_01:0") => `x-pi-image:v1?s=${SESSION}&ref=${rfc3986(ref)}&h=${DIGEST}&c=12&r=6&y=${y}`;

/** Cursor to a screen cell, as herdr's attach stream places it (0-based here, 1-based on the wire). */
const at = (row: number, col: number) => `\x1b[${row + 1};${col + 1}H`;
/** One marker cell as the extension writes it and herdr re-emits it: link, U+2800, end of link. */
const marker = (y: number, ref?: string) => `\x1b]8;;${uri(y, ref)}\x1b\\\u2800\x1b]8;;\x1b\\`;
/** A 12 x 6 image at column 2, row 3: its markers at column 14, rows 4..8 (y = 1..5). */
const image = (ref?: string, top = 3) => [1, 2, 3, 4, 5].map((y) => at(top + y, 14) + marker(y, ref)).join("");

const terminals: TestTerminal[] = [];
afterEach(() => { for (const term of terminals.splice(0)) term.dispose(); });

/** Real parser and cells. As in openTerminal, let libghostty keep the OSC link. */
async function terminal(cols = 40, rows = 12) {
  const term = await testTerminal({ cols, rows });
  terminals.push(term);
  const layer = new TerminalImageLayer(term, () => null);
  term.parser.registerOscHandler(8, (payload) => { layer.hyperlink(payload); return false; });
  const write = async (data: string) => {
    term.write(data);
    layer.update();
    return layer.placements.map((placement) => `${placement.ref} ${placement.left},${placement.top} rows ${placement.firstRow}-${placement.lastRow}`);
  };
  return { term, layer, write };
}

/**
 * herdr 0.9.5 attach bytes, captured from an isolated herdr by scripts/terminal-image-attach-probe.ts
 * (server WebSocket; a loopback MachineRelay carried the same bytes). `{URIn}` stands for the marker URI
 * of row n. draw: five markers of a 12 x 6 image at column 14, rows 4..8, and one more at row 12;
 * bare: the program rewrote row 8's marker as U+2800 without the link; bareAll: rows 4..7 too;
 * restore: the markers written again.
 */
const HERDR_MARKER_FRAMES = {
  draw: "\u001b[?2026h\u001b[?25l\u001b]8;;\u001b\\\u001b[5;3H\u001b[0;39;48;5;236m            \u001b]8;;{URI1}\u001b\\\u2800\u001b[6;3H\u001b]8;;\u001b\\            \u001b]8;;{URI2}\u001b\\\u2800\u001b[7;3H\u001b]8;;\u001b\\            \u001b]8;;{URI3}\u001b\\\u2800\u001b[8;3H\u001b]8;;\u001b\\            \u001b]8;;{URI4}\u001b\\\u2800\u001b[9;3H\u001b]8;;\u001b\\            \u001b]8;;{URI5}\u001b\\\u2800\u001b[13;15H\u001b[0;39;49m\u001b]8;;\u001b\\\u001b]8;;{URI1}\u001b\\\u2800\u001b]8;;\u001b\\\u001b[0m\u001b[21;1H\u001b[?25h\u001b[?2026l\u001b[21;1H\u001b[?25h",
  bare: "\u001b[?2026h\u001b[?25l\u001b]8;;\u001b\\\u001b[9;15H\u001b[0;39;48;5;236m\u2800\u001b[0m\u001b[21;1H\u001b[?25h\u001b[?2026l\u001b[21;1H\u001b[?25h",
  bareAll: "\u001b[?2026h\u001b[?25l\u001b]8;;\u001b\\\u001b[5;15H\u001b[0;39;49m\u2800\u001b[6;15H\u2800\u001b[7;15H\u2800\u001b[8;15H\u2800\u001b[0m\u001b[21;1H\u001b[?25h\u001b[?2026l\u001b[21;1H\u001b[?25h",
  restore: "\u001b[?2026h\u001b[?25l\u001b]8;;\u001b\\\u001b[5;15H\u001b[0;39;48;5;236m\u001b]8;;{URI1}\u001b\\\u2800\u001b[6;15H\u001b]8;;\u001b\\\u001b]8;;{URI2}\u001b\\\u2800\u001b[7;15H\u001b]8;;\u001b\\\u001b]8;;{URI3}\u001b\\\u2800\u001b[8;15H\u001b]8;;\u001b\\\u001b]8;;{URI4}\u001b\\\u2800\u001b[9;15H\u001b]8;;\u001b\\\u001b]8;;{URI5}\u001b\\\u2800\u001b]8;;\u001b\\\u001b[0m\u001b[21;1H\u001b[?25h\u001b[?2026l\u001b[21;1H\u001b[?25h",
} as const;

describe("terminal image markers from real herdr attach bytes", () => {
  it("drops a marker herdr rewrote as a bare U+2800, keeps the rest, and takes it back when rewritten", async () => {
    const { term, write } = await terminal(80, 24);
    const frame = (name: keyof typeof HERDR_MARKER_FRAMES) => HERDR_MARKER_FRAMES[name].replace(/\{URI(\d)\}/g, (_, y: string) => uri(Number(y)));
    expect(await write(frame("draw"))).toEqual(["pi:call_01:0 2,3 rows 3-8", "pi:call_01:0 2,11 rows 11-12"]);
    expect(await write(frame("bare"))).toEqual(["pi:call_01:0 2,3 rows 3-7", "pi:call_01:0 2,11 rows 11-12"]);
    // the cell still shows U+2800: only the link went
    expect(term.buffer.active.getLine(8)?.getCell(14)?.getChars()).toBe("\u2800");
    expect(await write(frame("bareAll"))).toEqual(["pi:call_01:0 2,11 rows 11-12"]);
    expect(await write(frame("restore"))).toEqual(["pi:call_01:0 2,3 rows 3-8", "pi:call_01:0 2,11 rows 11-12"]);
  });

  it("is not thrown by where the stream is cut into chunks", async () => {
    const { write } = await terminal(80, 24);
    const draw = HERDR_MARKER_FRAMES.draw.replace(/\{URI(\d)\}/g, (_, y: string) => uri(Number(y)));
    // one write per character: an OSC, its U+2800 and the end of its link in separate writes
    for (const char of draw.slice(0, -1)) await write(char);
    expect(await write(draw.slice(-1))).toEqual(["pi:call_01:0 2,3 rows 3-8", "pi:call_01:0 2,11 rows 11-12"]);
  });
});

describe("terminal image markers on a libghostty screen", () => {
  it("reads no row before a marker link went by, nor after a reset until one comes again", async () => {
    const { term, layer, write } = await terminal();
    // a marker cell libghostty keeps, written before the layer heard any marker link: not read
    term.write(`\x1b]8;;${uri(1)}\x1b\\`);
    term.write(`${at(4, 14)}\u2800\x1b]8;;\x1b\\`);
    layer.reset();
    layer.update();
    expect(layer.placements).toEqual([]);
    expect(await write(image())).toEqual(["pi:call_01:0 2,3 rows 3-8"]);
    layer.reset();
    expect(layer.placements).toEqual([]);
  });

  it("keeps a marker link on its cell without making it a link anyone opens", async () => {
    const { term, write } = await terminal();
    await write(image());
    expect(term.buffer.active.getLine(4)?.hyperlink?.(14)).toBe(uri(1));
    const links = hyperlinkProvider(() => term.buffer.active, (uri) => isWebLink(uri) || fileUriPath(uri) !== null, () => {});
    links.provideLinks(5, (found) => expect(found).toBeUndefined());
    // the cell after it, printed once the link ended, carries none
    expect(term.buffer.active.getLine(4)?.hyperlink?.(15) ?? null).toBeNull();
  });

  it("places an image where herdr writes its markers", async () => {
    const { write } = await terminal();
    expect(await write(image())).toEqual(["pi:call_01:0 2,3 rows 3-8"]);
    // a frame that rewrites the same markers (a redraw) keeps it where it is
    expect(await write(image())).toEqual(["pi:call_01:0 2,3 rows 3-8"]);
    // a provider's composite id (OpenAI Responses `${call_id}|${item id}`), punctuated, is the same
    const { write: writeComposite } = await terminal();
    expect(await writeComposite(image("pi:call_E2E|fc_(x)*!':0"))).toEqual(["pi:call_E2E|fc_(x)*!':0 2,3 rows 3-8"]);
  });

  it("forgets a marker cell overwritten by U+2800 without its link (the glyph alone proves nothing)", async () => {
    const { write } = await terminal();
    await write(image());
    // herdr rewrites a cell whose link went: the bare character, the link already ended
    expect(await write(`${at(8, 14)}\u2800`)).toEqual(["pi:call_01:0 2,3 rows 3-7"]);
    // with an explicit end of link first, as herdr writes it after a linked cell
    expect(await write(`\x1b]8;;https://example.com/\x1b\\x${at(7, 14)}\x1b]8;;\x1b\\\u2800`)).toEqual(["pi:call_01:0 2,3 rows 3-6"]);
    // every marker overwritten so: the image is gone, though every cell still shows U+2800
    expect(await write([4, 5, 6].map((row) => `${at(row, 14)}\u2800`).join(""))).toEqual([]);
  });

  it("draws only the rows that still carry a marker, and not the image line over an overwritten first marker", async () => {
    const { write } = await terminal();
    await write(image());
    expect(await write(`${at(6, 14)}\u2800`)).toEqual(["pi:call_01:0 2,3 rows 3-5", "pi:call_01:0 2,3 rows 7-8"]);
    // the first marker (y = 1, row 4) overwritten: row 4 is not taken for the image line
    expect(await write(`${at(4, 14)}\u2800`)).toEqual(["pi:call_01:0 2,3 rows 5-5", "pi:call_01:0 2,3 rows 7-8"]);
  });

  it("ends a marker under another link, a run printed through it, or a different marker", async () => {
    const { write } = await terminal();
    await write(image());
    expect(await write(`${at(8, 14)}\x1b]8;;https://example.com/\x1b\\\u2800\x1b]8;;\x1b\\`)).toEqual(["pi:call_01:0 2,3 rows 3-7"]);
    expect(await write(`${at(7, 12)}ab\u2800`)).toEqual(["pi:call_01:0 2,3 rows 3-6"]);
    // another image's marker written over this one's cell: that cell is the other image's now
    expect(await write(at(6, 14) + marker(1, "pi:call_02:0"))).toEqual(["pi:call_01:0 2,3 rows 3-5", "pi:call_02:0 2,5 rows 5-6"]);
  });

  it("marks nothing for a marker link with no cell, a run of cells, or a forged one", async () => {
    expect(await (await terminal()).write(`${at(4, 14)}\x1b]8;;${uri(1)}\x1b\\\x1b]8;;\x1b\\`)).toEqual([]);
    expect(await (await terminal()).write(`${at(4, 14)}\x1b]8;;${uri(1)}\x1b\\\u2800\u2800\x1b]8;;\x1b\\`)).toEqual([]);
    expect(await (await terminal()).write(`${at(4, 14)}\x1b]8;;x-pi-image:v1?s=x\x1b\\\u2800\x1b]8;;\x1b\\`)).toEqual([]);
    // libghostty keeps the link a cell was printed under: one printed on another row under a marker link still open
    // stands for that marker there too
    expect(await (await terminal()).write(`${at(9, 20)}\x1b]8;;${uri(2)}\x1b\\\u2800${at(10, 20)}\u2800\x1b]8;;\x1b\\`))
      .toEqual(["pi:call_01:0 8,7 rows 8-9", "pi:call_01:0 8,8 rows 9-10"]);
  });

  it("moves with its rows (erase, scroll, inserted characters) and goes with a reset; the next full frame brings it back", async () => {
    const erased = await terminal();
    await erased.write(image());
    expect(await erased.write(`${at(8, 0)}\x1b[2K`)).toEqual(["pi:call_01:0 2,3 rows 3-7"]);
    // two characters inserted before a marker move it, and the footprint it names, along its row
    const shifted = await terminal();
    await shifted.write(image());
    expect(await shifted.write(`${at(7, 0)}\x1b[2@`)).toEqual(["pi:call_01:0 2,3 rows 3-6", "pi:call_01:0 4,3 rows 6-7", "pi:call_01:0 2,3 rows 8-8"]);
    const { write } = await terminal();
    await write(image());
    // a line feed at the bottom scrolls every row: the markers, and the image, go up with them
    expect(await write(`${at(11, 0)}\n`)).toEqual(["pi:call_01:0 2,2 rows 2-7"]);
    // herdr's full frame: erase, then every cell again
    expect(await write(`\x1b[2J${image()}`)).toEqual(["pi:call_01:0 2,3 rows 3-8"]);
    expect(await write("\x1b[3S")).toEqual(["pi:call_01:0 2,0 rows 0-5"]);
    expect(await write(`\x1b[2J${image()}`)).toEqual(["pi:call_01:0 2,3 rows 3-8"]);
    expect(await write("\x1bc")).toEqual([]);
    // after a reset the stream's open link is gone too: a bare U+2800 marks nothing
    expect(await write(`\x1b]8;;${uri(1)}\x1b\\\x1bc${at(4, 14)}\u2800`)).toEqual([]);
  });

  it("reads the rows in view: a view scrolled back shows the images of the rows it shows", async () => {
    const term = await testTerminal({ cols: 40, rows: 12, scrollback: 100 });
    terminals.push(term);
    const layer = new TerminalImageLayer(term, () => null);
    term.parser.registerOscHandler(8, (payload) => { layer.hyperlink(payload); return false; });
    term.write(image());
    // twelve lines more push the image's rows into history
    term.write(`${at(11, 0)}${"\n".repeat(12)}`);
    layer.update();
    expect(layer.placements).toEqual([]);
    term.scrollFromBottom(12);
    layer.update();
    expect(layer.placements.map((placement) => `${placement.left},${placement.top} rows ${placement.firstRow}-${placement.lastRow}`)).toEqual(["2,3 rows 3-8"]);
  });

  it("reads no more than a screen can honestly hold", () => {
    const cols = 50, rows = 60;
    // every cell a lone marker of its own picture
    const line = (y: number): ScreenLine => ({
      isWrapped: false, length: cols,
      getCell: () => undefined,
      translateToString: () => "\u2800",
      hyperlink: (x) => uri(1, `pi:call_${y * cols + x}:0`),
    });
    const markers = screenMarkers({ viewportY: 0, getLine: line }, { cols, rows });
    expect(cols * rows).toBeGreaterThan(MAX_MARKER_CELLS);
    expect(markers.cells.length).toBe(MAX_MARKER_CELLS);
  });
});

const png = (width: number, height: number) => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
};

describe("imageDimensions", () => {
  it("reads the header of each supported type without decoding", () => {
    expect(imageDimensions(png(64, 32), "image/png")).toEqual({ width: 64, height: 32 });
    expect(imageDimensions(new Uint8Array([...new TextEncoder().encode("GIF89a"), 10, 0, 20, 0]), "image/gif")).toEqual({ width: 10, height: 20 });
    // JPEG: SOI, an APP0 segment, then SOF0 with height 300 and width 400
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0x03, 0, 0, 0, 0]);
    expect(imageDimensions(jpeg, "image/jpeg")).toEqual({ width: 400, height: 300 });
    const webp = new Uint8Array(30);
    webp.set(new TextEncoder().encode("RIFF"), 0);
    webp.set(new TextEncoder().encode("WEBPVP8X"), 8);
    webp.set([99, 0, 0, 49, 0, 0], 24);
    expect(imageDimensions(webp, "image/webp")).toEqual({ width: 100, height: 50 });
  });

  it("answers null for bytes that are not the type they claim", () => {
    expect(imageDimensions(png(1, 1), "image/jpeg")).toBeNull();
    expect(imageDimensions(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml")).toBeNull();
    expect(imageDimensions(new Uint8Array([0x89, 0x50]), "image/png")).toBeNull();
  });
});

const digestOf = (bytes: Uint8Array) => Bun.CryptoHasher.hash("sha256", bytes, "hex").slice(0, 32);
const SMALL = digestOf(png(8, 8));
const answer = (body: Uint8Array, headers: Record<string, string> = {}, status = 200) =>
  new Response(body as Uint8Array<ArrayBuffer>, { status, headers: { "content-type": "image/png", "x-herdr-pi-session": SESSION, ...headers } });
/** Until no load the loader started is still on its way: the stubbed fetch, read and decode chains settled. */
const settled = async (loader: TerminalImageLoader) => {
  for (const deadline = Date.now() + 5_000; loader.loading > 0 && Date.now() < deadline;) await Bun.sleep(1);
  expect(loader.loading).toBe(0);
};

describe("TerminalImageLoader", () => {
  const decode = async (blob: Blob) => ({ url: `blob:${blob.size}`, width: 1, height: 1 });
  const none = () => new Set<string>();

  it("draws an image only with the session echo, a supported type and a sane size", async () => {
    const answers: Record<string, () => Response> = {
      ok: () => answer(png(64, 64)),
      old: () => answer(png(64, 64), { "x-herdr-pi-session": "" }),
      other: () => answer(png(64, 64), { "x-herdr-pi-session": "another-session" }),
      changed: () => answer(png(65, 64)),
      declared: () => answer(png(64, 64), { "content-length": String(IMAGE_LIMITS.bytes + 1) }),
      svg: () => answer(new TextEncoder().encode("<svg/>"), { "content-type": "image/svg+xml" }),
      liar: () => answer(new TextEncoder().encode("<svg/>")),
      huge: () => answer(png(IMAGE_LIMITS.side + 1, 2)),
      wide: () => answer(png(4096, 4097)),
      big: () => answer(new Uint8Array(IMAGE_LIMITS.bytes + 1)),
    };
    const loader = new TerminalImageLoader(decode, async (url) => answers[url]!());
    let changes = 0;
    loader.onChange = () => { changes++; };
    const digest = digestOf(png(64, 64));
    for (const key of Object.keys(answers)) expect(loader.get(key, key, SESSION, digest, none)).toBeNull();
    await settled(loader);
    expect(loader.get("ok", "ok", SESSION, digest, none)?.url).toMatch(/^blob:/);
    for (const key of Object.keys(answers).filter((key) => key !== "ok")) expect(loader.get(key, key, SESSION, digest, none)).toBeNull();
    expect(Object.fromEntries(loader.refusals.map(({ key, reason }) => [key, reason]))).toEqual({
      old: "session", other: "session", svg: "type", liar: "header", huge: "pixels", wide: "pixels", big: "size",
      changed: "digest", declared: "size",
    });
    expect(changes).toBe(1);
    loader.dispose();
  });

  it("limits the backlog, keeps reading after a stream error and checks actual decoded dimensions", async () => {
    const slow = Promise.withResolvers<void>();
    let asked = 0;
    const loader = new TerminalImageLoader(async () => ({ url: "blob:oversized", width: 1, height: IMAGE_LIMITS.side + 1 }), async (url) => {
      asked++;
      await slow.promise;
      if (url === "cut") return new Response(new ReadableStream({ start(controller) { controller.error(new Error("interrupted")); } }), { headers: { "x-herdr-pi-session": SESSION, "content-type": "image/png" } });
      if (url === "changed") return answer(png(8, 8));
      return new Response(null, { status: 403 });
    });
    for (let i = 0; i < 1000; i++) loader.get(String(i), "refused", SESSION, SMALL, none);
    expect(asked).toBe(IMAGE_LIMITS.concurrent);
    expect(loader.loading).toBeLessThanOrEqual(2 * IMAGE_LIMITS.entries + IMAGE_LIMITS.concurrent);
    slow.resolve();
    await settled(loader);
    loader.get("cut", "cut", SESSION, SMALL, none);
    loader.get("changed", "changed", SESSION, SMALL, none);
    await settled(loader);
    expect(loader.refusals).toContainEqual({ key: "cut", reason: "network" });
    expect(loader.refusals).toContainEqual({ key: "changed", reason: "pixels" });
    expect(loader.cached).toBe(0);
    loader.dispose();
  });

  it("asks again for an image the pane's session has not written yet, and once for a forged one", async () => {
    let now = 0;
    const asked: string[] = [];
    let written = false;
    const loader = new TerminalImageLoader(decode, async (url) => {
      asked.push(url);
      if (url === "late") return written ? answer(png(8, 8)) : new Response("{}", { status: 404 });
      return answer(png(8, 8), { "content-type": "image/svg+xml" });
    }, () => now);
    loader.get("late", "late", SESSION, SMALL, none);
    loader.get("forged", "forged", SESSION, SMALL, none);
    await settled(loader);
    // within the back-off nothing is asked again; a refused type is never asked again
    expect(loader.get("late", "late", SESSION, SMALL, none)).toBeNull();
    now = 2_000;
    written = true;
    loader.get("forged", "forged", SESSION, SMALL, none);
    expect(loader.get("late", "late", SESSION, SMALL, none)).toBeNull();
    await settled(loader);
    expect(loader.get("late", "late", SESSION, SMALL, none)).not.toBeNull();
    expect(asked).toEqual(["late", "forged", "late"]);
    loader.dispose();
  });

  it("decodes two at a time and keeps the cache bounded without dropping what is on screen", async () => {
    let running = 0, peak = 0, decoded = 0;
    // each decode waits until the test lets it go: loads overlap as far as the loader lets them, and the limit shows
    const decoding: (() => void)[] = [];
    const loader = new TerminalImageLoader(async (blob) => {
      running++; peak = Math.max(peak, running);
      await new Promise<void>((resolve) => decoding.push(resolve));
      running--; decoded++;
      return { url: `blob:${blob.size}`, width: 1, height: 1 };
    }, async () => answer(png(8, 8)));
    const keys = Array.from({ length: IMAGE_LIMITS.entries + 8 }, (_, i) => `k${i}`);
    const shown = new Set(["k0"]);
    for (const key of keys) loader.get(key, key, SESSION, SMALL, () => shown);
    // one decode let go once as many as may run at once are decoding (or all that are left)
    for (const deadline = Date.now() + 5_000; decoded < keys.length && Date.now() < deadline;) {
      if (decoding.length >= Math.min(IMAGE_LIMITS.concurrent, keys.length - decoded)) decoding.shift()!();
      await Bun.sleep(1);
    }
    expect(decoded).toBe(keys.length);
    await settled(loader);
    expect(peak).toBe(IMAGE_LIMITS.concurrent);
    expect(loader.cached).toBe(IMAGE_LIMITS.entries);
    expect(loader.get("k0", "k0", SESSION, SMALL, () => shown)).not.toBeNull();
    loader.dispose();
    expect(loader.cached).toBe(0);
  });
});

describe("terminalImageSource", () => {
  const placement = { image: `${SESSION}\npi:call_01:0\n${DIGEST}`, ref: "pi:call_01:0", session: SESSION, digest: DIGEST };

  it("asks the terminal's own PC and pane, with the marker's session and digest", () => {
    const local = terminalImageSource("local", "w1:p1", placement)!;
    expect(local.url).toBe(`/api/pane/conversation/image?pane_id=w1%3Ap1&ref=pi%3Acall_01%3A0&session=${SESSION}&digest=${DIGEST}`);
    const remote = terminalImageSource("pc 2", "w1:p1", placement)!;
    expect(remote.url.startsWith("/api/machines/pc%202/pane/conversation/image?pane_id=w1%3Ap1&")).toBe(true);
    // the same ref and session on two PCs, or two panes, are two images
    expect(new Set([local.key, remote.key, terminalImageSource("local", "w1:p2", placement)!.key]).size).toBe(3);
    expect(terminalImageSource("local", null, placement)).toBeNull();
  });

  it("sends a composite tool call id whole, so the PC's server reads back the marker's own ref", () => {
    const ref = "pi:call_E2E|fc_(x)*!'+/=:0";
    const composite = { image: `${SESSION}\n${ref}\n${DIGEST}`, ref, session: SESSION, digest: DIGEST };
    for (const machine of ["local", "pc 2"]) {
      const url = new URL(terminalImageSource(machine, "w1:p1", composite)!.url, "http://127.0.0.1");
      expect(url.pathname).toBe(machine === "local" ? "/api/pane/conversation/image" : "/api/machines/pc%202/pane/conversation/image");
      expect(Object.fromEntries(url.searchParams)).toEqual({ pane_id: "w1:p1", ref, session: SESSION, digest: DIGEST });
    }
  });
});

/** Only the DOM is doubled: the parser, viewport, placement, response checks and layer are real. */
class Box extends EventTarget {
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: Box[] = [];
  parentElement: Box | null = null;
  ownerDocument = { createElement: () => new Box() };
  clientWidth = 400;
  clientHeight = 240;
  get firstElementChild(): Box | undefined { return this.children[0]; }
  appendChild(child: Box) { this.children.push(child); child.parentElement = this; }
  remove() { if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; }
  setAttribute() {}
  press(type: string, button = 0) { return this.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { button })); }
}

async function view() {
  const term = await testTerminal({ cols: 40, rows: 12 });
  terminals.push(term);
  const screen = new Box();
  const element = { querySelector: (selector: string) => selector === ".xterm-screen" ? screen : null } as unknown as HTMLElement;
  const vt = { ...term, element, searchRevision: 0, scrollOffsetPixels: 0 };
  const write = (text: string) => { term.write(text.replaceAll(DIGEST, SMALL)); vt.searchRevision++; };
  return { screen, vt, write };
}

describe("terminal image overlay", () => {
  it("places a pasted picture's file-ref markers like a tool image's", async () => {
    const { write } = await terminal();
    expect(await write(image("file:/home/u/.ovis/paste 1.png"))).toEqual(["file:/home/u/.ovis/paste 1.png 2,3 rows 3-8"]);
  });

  it("clips an image to its surviving rows and opens only a current left click by the full bound URL", async () => {
    const { screen, vt, write } = await view();
    const ref = "file:/home/u/image #1.png", urls: string[] = [], opened: unknown[] = [];
    const loader = new TerminalImageLoader(async () => ({ url: "blob:local", width: 8, height: 8 }), async (url) => { urls.push(url); return answer(png(8, 8)); });
    const layer = new TerminalImageLayer(vt, (p) => terminalImageSource("pc 2", "w1:p1", p), loader);
    layer.onOpen = (image) => opened.push(image);
    vt.parser.registerOscHandler(8, (payload) => { layer.hyperlink(payload); return false; });
    try {
      write(image(ref, -2));
      layer.update();
      await settled(loader);
      const box = screen.firstElementChild!.firstElementChild!;
      expect(box.style).toMatchObject({ left: "20px", top: "0px", width: "120px", height: "80px" });
      expect(box.firstElementChild!.style).toMatchObject({ top: "-40px", height: "120px" });
      expect(box.press("mousedown")).toBe(false);
      expect(box.press("click", 1)).toBe(true);
      expect(box.press("click")).toBe(false);
      const query = new URLSearchParams({ pane_id: "w1:p1", ref, session: SESSION, digest: SMALL });
      const src = `/api/machines/pc%202/pane/conversation/image?${query}`;
      expect(urls).toEqual([src]);
      expect(opened).toEqual([{ ref, type: "image/png", src }]);
      write("\x1b[2J");
      layer.update();
      expect(screen.firstElementChild!.children).toEqual([]);
      box.press("click");
      expect(opened.length).toBe(1);
    } finally { layer.dispose(); }
    expect(screen.children).toEqual([]);
  });

  it("tracks a one-row image across a fractional scroll, a resize and a change of session", async () => {
    const { screen, vt, write } = await view();
    const requested: string[] = [];
    const loader = new TerminalImageLoader(async () => ({ url: "blob:row", width: 8, height: 8 }), async (url) => {
      requested.push(url);
      return answer(png(8, 8), { "x-herdr-pi-session": new URL(url, "https://example.org").searchParams.get("session")! });
    });
    const layer = new TerminalImageLayer(vt, (p) => terminalImageSource("local", "w1:p1", p), loader);
    vt.parser.registerOscHandler(8, (payload) => { layer.hyperlink(payload); return false; });
    try {
      const strip = at(4, 14) + marker(0).replace("&r=6", "&r=1");
      write(strip);
      layer.update();
      await settled(loader);
      const grid = screen.firstElementChild!;
      expect(grid.firstElementChild!.style).toMatchObject({ top: "80px", height: "20px" });
      vt.scrollOffsetPixels = 5;
      layer.update();
      expect(grid.firstElementChild!.style["top"]).toBe("85px");
      layer.clear();
      expect(grid.children).toEqual([]);
      screen.clientWidth = 320;
      layer.update();
      expect(grid.firstElementChild!.style["width"]).toBe("96px");
      expect(requested.length).toBe(1);
      write(strip.replace(SESSION, "later"));
      layer.update();
      expect(grid.children).toEqual([]);
      await settled(loader);
      expect(requested.length).toBe(2);
      expect(requested[1]).toContain("session=later");
      expect(grid.children.length).toBe(1);
    } finally { layer.dispose(); }
  });

  it("does not resurrect erased placements when a pending request finishes", async () => {
    const { screen, vt, write } = await view();
    const pending = Promise.withResolvers<Response>();
    const loader = new TerminalImageLoader(async () => ({ url: "blob:late", width: 8, height: 8 }), () => pending.promise);
    const layer = new TerminalImageLayer(vt, (p) => terminalImageSource("local", "w1:p1", p), loader);
    write(image());
    layer.update(true);
    expect(loader.loading).toBe(1);
    write("\x1b[2J");
    layer.update();
    pending.resolve(answer(png(8, 8)));
    await settled(loader);
    expect(screen.firstElementChild!.children).toEqual([]);
    layer.dispose();
  });

  it("arms only for pi, finds early markers, and cancels on reconnect, agent change and disposal", async () => {
    const { screen, vt, write } = await view();
    const reads: RequestInit[] = [];
    let agent = "codex";
    const images = watchPiImages(vt, "w1:p1", () => agent, {
      machine: "local", open() {},
      request: async (_, init) => { reads.push(init); return new Response(null, { status: 403 }); },
    });
    expect(vt.parser.hasOsc(8)).toBe(false);
    write(image());
    images.draw();
    expect(screen.children).toEqual([]);
    expect(reads).toEqual([]);
    agent = "pi";
    images.draw();
    expect(reads[0]).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error" });
    expect(vt.parser.hasOsc(8)).toBe(true);
    images.reset();
    expect(reads[0]!.signal!.aborted).toBe(true);
    images.draw();
    expect(reads).toHaveLength(1);
    write(image());
    images.draw();
    expect(reads).toHaveLength(2);
    agent = "claude";
    images.draw();
    expect(reads[1]!.signal!.aborted).toBe(true);
    expect(screen.children).toEqual([]);
    expect(vt.parser.hasOsc(8)).toBe(false);
    agent = "pi";
    images.draw();
    images.dispose();
    expect(reads[2]!.signal!.aborted).toBe(true);
    expect(vt.parser.hasOsc(8)).toBe(false);
  });
});
