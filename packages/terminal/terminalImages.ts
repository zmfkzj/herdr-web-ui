/**
 * Pi images in the terminal (docs/terminal-images.md). The Pi images extension marks rows
 * with one linked U+2800 cell right of the image; herdr keeps the link, not the pixels. libghostty keeps
 * that link on the cell it was printed under, so this module reads the marker cells off the rows in view,
 * fetches each image from the pane's own pi session, and draws it over its rows in a layer above the text.
 *
 * Nothing here writes to the terminal or decides what a cell holds: the attach stream stays the truth. A
 * marker cell counts while it shows U+2800 under its link: anything printed over it, an erase or a reset
 * takes it away, and a scroll or a reflow moves it with its row. The image is drawn only when the server
 * finds it in the session the marker names with the digest it names.
 */
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import type { ScreenLine, ScreenRows } from "./terminalScreen.ts";
import { machinePath } from "../protocol/machines.ts";
import {
  PI_SESSION_HEADER,
  TERMINAL_IMAGE_MARKER_CHAR,
  TERMINAL_IMAGE_SCHEME,
  parseTerminalImageMarker,
  terminalImagePlacements,
  type MarkerCell,
  type TerminalImageMarker,
  type TerminalImagePlacement,
} from "../protocol/terminal-images.ts";

/** More marker cells than a screen can honestly hold are forged: the rest are not read. */
export const MAX_MARKER_CELLS = 2048;
const INLINE_MARKERS: Readonly<Record<string, boolean>> = { pi: true };

/** What the markers are read from: the terminal's rows, history first, and the first one in view. */
export type MarkerRows = Pick<ScreenRows, "viewportY" | "getLine">;

/** The marker cells in view, by view coordinates, and whether a cell in view shows U+2800 without being one. */
export interface ScreenMarkers {
  cells: MarkerCell[];
  bare: (x: number, y: number) => boolean;
}

/**
 * The marker cells of the rows in view: a cell that shows U+2800 and keeps an `x-pi-image:` link that is a
 * marker. A marker is one cell: a run of U+2800 printed under one link (beside each other on a row) is a
 * link's text, and none of it counts. `bare` is a U+2800 in view that is no marker (one written over
 * without its link). At most MAX_MARKER_CELLS are read.
 */
export function screenMarkers(rows: MarkerRows, screen: { cols: number; rows: number }): ScreenMarkers {
  const lines = new Map<number, ScreenLine | undefined>();
  const lineAt = (y: number): ScreenLine | undefined => {
    if (!lines.has(y)) lines.set(y, y >= 0 && y < screen.rows ? rows.getLine(rows.viewportY + y) : undefined);
    return lines.get(y);
  };
  const shows = (line: ScreenLine, x: number): boolean => x >= 0 && x < line.length && line.translateToString(false, x, x + 1) === TERMINAL_IMAGE_MARKER_CHAR;
  const parsed = new Map<string, TerminalImageMarker | null>();
  const cells: MarkerCell[] = [];
  const found = new Set<string>();
  read: for (let y = 0; y < screen.rows; y++) {
    const line = lineAt(y);
    if (!line?.hyperlink) continue;
    const width = Math.min(line.length, screen.cols);
    for (let x = 0; x < width; x++) {
      const uri = line.hyperlink(x);
      if (uri === null || !uri.startsWith(TERMINAL_IMAGE_SCHEME) || !shows(line, x)) continue;
      // another U+2800 beside it under the same link: printed as one run, no marker
      if ((x > 0 && line.hyperlink(x - 1) === uri && shows(line, x - 1)) || (x + 1 < line.length && line.hyperlink(x + 1) === uri && shows(line, x + 1))) continue;
      let marker = parsed.get(uri);
      if (marker === undefined) {
        if (parsed.size >= MAX_MARKER_CELLS) break read;
        marker = parseTerminalImageMarker(uri);
        parsed.set(uri, marker);
      }
      if (marker === null) continue;
      cells.push({ x, y, marker });
      found.add(`${x},${y}`);
      if (cells.length >= MAX_MARKER_CELLS) break read;
    }
  }
  return {
    cells,
    bare: (x, y) => {
      const line = lineAt(y);
      return line !== undefined && !found.has(`${x},${y}`) && shows(line, x);
    },
  };
}

/** Bounds of what a terminal decodes for images. */
export const IMAGE_LIMITS = {
  /** bytes of one image */
  bytes: 8 * 1024 * 1024,
  /** decoded pixels of one image, and its longest side */
  pixels: 4096 * 4096,
  side: 8192,
  /** images fetched or decoded at the same time */
  concurrent: 2,
  /** images kept decoded, and their total encoded bytes */
  entries: 32,
  cacheBytes: 48 * 1024 * 1024,
  /** images that failed, remembered so a screen of forged markers fetches each once */
  failures: 256,
} as const;

const TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Width and height in an image's header, read without decoding; null when it is not that type. */
export function imageDimensions(bytes: Uint8Array, type: string): { width: number; height: number } | null {
  const u32 = (at: number) => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
  const u16 = (at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
  const le16 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8);
  const le24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
  const ascii = (at: number, text: string) => Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)).every((code, index) => bytes[at + index] === code);
  if (type === "image/png") {
    if (bytes.length < 24 || u32(0) !== 0x89504e47 || u32(4) !== 0x0d0a1a0a || !ascii(12, "IHDR")) return null;
    return { width: u32(16), height: u32(20) };
  }
  if (type === "image/gif") {
    if (bytes.length < 10 || !(ascii(0, "GIF87a") || ascii(0, "GIF89a"))) return null;
    return { width: le16(6), height: le16(8) };
  }
  if (type === "image/webp") {
    if (bytes.length < 30 || !ascii(0, "RIFF") || !ascii(8, "WEBP")) return null;
    if (ascii(12, "VP8 ")) return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (ascii(12, "VP8L")) {
      const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (ascii(12, "VP8X")) return { width: le24(24) + 1, height: le24(27) + 1 };
    return null;
  }
  if (type === "image/jpeg") {
    if (bytes.length < 4 || u16(0) !== 0xffd8) return null;
    for (let at = 2; at + 9 < bytes.length;) {
      if (bytes[at] !== 0xff) return null;
      const kind = bytes[at + 1]!;
      if (kind === 0xff) { at++; continue; }
      if (kind === 0xd8 || kind === 0x01 || (kind >= 0xd0 && kind <= 0xd7)) { at += 2; continue; }
      const length = u16(at + 2);
      // start-of-frame markers, except DHT, JPG and DAC that share the range
      if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return { width: u16(at + 7), height: u16(at + 5) };
      if (length < 2) return null;
      at += 2 + length;
    }
    return null;
  }
  return null;
}

export interface LoadedImage { url: string; width: number; height: number; bytes: number; type: string }
type Entry =
  | { state: "ready"; image: LoadedImage }
  | { state: "loading" }
  /** `retry`: when it may be asked for again; a refusal that cannot change has none */
  | { state: "failed"; retry: number | null; attempts: number };

/** Why an image is not drawn; for tests and diagnostics, never shown as UI. */
export type ImageRefusal = "status" | "session" | "digest" | "type" | "size" | "header" | "pixels" | "decode" | "network";
/** A missing image may only be late (pi writes its result as it draws it): asked again after these. */
const RETRY_MS = [1_000, 4_000, 15_000];

function fits({ width, height }: { width: number; height: number }): boolean {
  return width > 0 && height > 0 && width <= IMAGE_LIMITS.side && height <= IMAGE_LIMITS.side && width * height <= IMAGE_LIMITS.pixels;
}

export interface PiPictures {
  machine: string;
  /** The id the image endpoint accepts, if different from this terminal's stable id. */
  paneId?: string;
  request: (url: string, init: RequestInit) => Promise<Response>;
  open: (image: { ref: string; type: string; src: string }) => void;
}

/**
 * Fetches, checks and decodes images for one terminal, bounded in bytes, pixels, concurrency and
 * cache. A key names one image in one place: PC, pane, session, ref and digest. An image the
 * server does not have is asked for again a few times; one it refused for what it is (another
 * session, type, size) stays refused for the key, so a forged marker costs one request.
 */
export class TerminalImageLoader {
  #entries = new Map<string, Entry>();
  #queue: (() => void)[] = [];
  #active = 0;
  #failures = new Set<string>();
  #abort = new AbortController();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #waiting = false;
  #disposed = false;
  /** runs when an image becomes ready, or may be asked for again */
  onChange: (() => void) | null = null;
  readonly refusals: { key: string; reason: ImageRefusal }[] = [];

  constructor(
    private readonly decode: (blob: Blob) => Promise<{ url: string; width: number; height: number }> = decodeBlob,
    private readonly request: PiPictures["request"] = (url, init) => fetch(url, init),
    private readonly now: () => number = Date.now,
  ) {}

  /** The image when it is ready; otherwise null, and `onChange` runs once it is. */
  get(key: string, url: string, session: string, digest: string, inUse: () => Set<string>): LoadedImage | null {
    if (this.#disposed) return null;
    const entry = this.#entries.get(key);
    if (entry?.state === "ready") {
      // most recently used last
      this.#entries.delete(key);
      this.#entries.set(key, entry);
      return entry.image;
    }
    if (entry?.state === "loading") return null;
    if (entry?.state === "failed" && (entry.retry === null || this.now() < entry.retry)) return null;
    // A flood of distinct markers must not build an unbounded backlog while two requests wait.
    if (this.#queue.length >= IMAGE_LIMITS.entries * 2) { this.#waiting = true; return null; }
    clearTimeout(this.#timers.get(key));
    this.#timers.delete(key);
    this.#failures.delete(key);
    const attempts = entry?.state === "failed" ? entry.attempts : 0;
    this.#entries.set(key, { state: "loading" });
    void this.#load(key, url, session, digest).catch(() => this.#refuse(key, "network", true)).then((result) => {
      if (this.#disposed) { if ("image" in result) URL.revokeObjectURL(result.image.url); return; }
      if ("image" in result) {
        this.#entries.set(key, { state: "ready", image: result.image });
        if (this.#evict(inUse())) {
          this.onChange?.();
          return;
        }
        // All remaining bytes belong to visible images. Do not evict one, or fetch this one in a loop.
        URL.revokeObjectURL(result.image.url);
        result = this.#refuse(key, "size");
      }
      const delay = result.retryable ? RETRY_MS[attempts] : undefined;
      this.#entries.set(key, { state: "failed", retry: delay === undefined ? null : this.now() + delay, attempts: attempts + 1 });
      this.#failures.add(key);
      if (this.#failures.size > IMAGE_LIMITS.failures) {
        const oldest = this.#failures.values().next().value!;
        this.#failures.delete(oldest);
        clearTimeout(this.#timers.get(oldest));
        this.#timers.delete(oldest);
        this.#entries.delete(oldest);
      }
      if (delay !== undefined) {
        this.#timers.set(key, setTimeout(() => { this.#timers.delete(key); if (!this.#disposed) this.onChange?.(); }, delay));
      }
    });
    return null;
  }

  #refuse(key: string, reason: ImageRefusal, retryable = false): { retryable: boolean } {
    this.refusals.push({ key, reason });
    if (this.refusals.length > 64) this.refusals.shift();
    return { retryable };
  }

  async #slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.#active >= IMAGE_LIMITS.concurrent) await new Promise<void>((resolve) => this.#queue.push(resolve));
    else this.#active++;
    try { return await work(); }
    finally {
      const next = this.#queue.shift();
      if (next) next(); // transfer this slot directly to the next waiter
      else if (!this.#disposed) this.#active--;
      if (this.#waiting) { this.#waiting = false; this.onChange?.(); }
    }
  }

  #load(key: string, url: string, session: string, digest: string): Promise<{ image: LoadedImage } | { retryable: boolean }> {
    return this.#slot(async () => {
      if (this.#disposed) return { retryable: false };
      const response = await this.request(url, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: this.#abort.signal });
      const discard = (reason: ImageRefusal, retryable = false) => {
        void response.body?.cancel().catch(() => {});
        return this.#refuse(key, reason, retryable);
      };
      if (!response.ok) return discard("status", response.status === 404 || response.status >= 500);
      // a bridge that did not check the session (an older bundle) answers without the echo
      if (response.headers.get(PI_SESSION_HEADER) !== session) return discard("session");
      const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!TYPES.has(type)) return discard("type");
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > IMAGE_LIMITS.bytes) return discard("size");
      const bytes = await readBounded(response, IMAGE_LIMITS.bytes);
      if (bytes === null) return this.#refuse(key, "size");
      const size = imageDimensions(bytes, type);
      if (size === null) return this.#refuse(key, "header");
      if (!fits(size)) return this.#refuse(key, "pixels");
      // The server checks both bindings even on HTTP LAN clients without SubtleCrypto.
      if (globalThis.crypto?.subtle) {
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        const actual = Array.from(hash.subarray(0, 16), (n) => n.toString(16).padStart(2, "0")).join("");
        if (actual !== digest) return this.#refuse(key, "digest");
      }
      if (this.#disposed) return { retryable: false };
      try {
        const decoded = await this.decode(new Blob([bytes], { type }));
        if (!fits(decoded)) {
          URL.revokeObjectURL(decoded.url);
          return this.#refuse(key, "pixels");
        }
        return { image: { ...decoded, bytes: bytes.length, type } };
      } catch { return this.#refuse(key, "decode"); }
    });
  }

  /** Keep the cache within its bounds, never dropping an image on screen. */
  #evict(inUse: Set<string>): boolean {
    const ready = [...this.#entries].filter((pair): pair is [string, Extract<Entry, { state: "ready" }>] => pair[1].state === "ready");
    let total = ready.reduce((sum, [, entry]) => sum + entry.image.bytes, 0);
    let count = ready.length;
    for (const [key, entry] of ready) {
      if (count <= IMAGE_LIMITS.entries && total <= IMAGE_LIMITS.cacheBytes) break;
      if (inUse.has(key)) continue;
      URL.revokeObjectURL(entry.image.url);
      this.#entries.delete(key);
      count--;
      total -= entry.image.bytes;
    }
    return count <= IMAGE_LIMITS.entries && total <= IMAGE_LIMITS.cacheBytes;
  }

  /** Images decoded now (for tests). */
  get cached(): number { return [...this.#entries.values()].filter((entry) => entry.state === "ready").length; }

  /** Images fetched or decoded now (for tests). */
  get loading(): number { return [...this.#entries.values()].filter((entry) => entry.state === "loading").length; }

  /** Forget everything decoded or pending (the terminal went away). */
  dispose(): void {
    this.#disposed = true;
    this.#abort.abort();
    this.#failures.clear();
    this.onChange = null;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    for (const entry of this.#entries.values()) if (entry.state === "ready") URL.revokeObjectURL(entry.image.url);
    this.#entries.clear();
    for (const resolve of this.#queue.splice(0)) resolve();
  }
}

/** Read a body, giving up past `limit` bytes. */
async function readBounded(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    return buffer.length > limit ? null : buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) { void reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes;
}

async function decodeBlob(blob: Blob): Promise<{ url: string; width: number; height: number }> {
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
  return { url, width: image.naturalWidth, height: image.naturalHeight };
}

export interface TerminalImageSource {
  /** the cache key: PC, pane, session and image */
  key: string;
  url: string;
}

/**
 * Where a placement's image is asked for: the PC and pane of the terminal that shows it (never
 * the marker's say), with the marker's session and digest for the server to check.
 */
export function terminalImageSource(machineId: string, paneId: string | null, placement: Pick<TerminalImagePlacement, "image" | "ref" | "session" | "digest">): TerminalImageSource | null {
  if (!paneId) return null;
  const query = new URLSearchParams({ pane_id: paneId, ref: placement.ref, session: placement.session, digest: placement.digest });
  return { key: `${machineId}\n${paneId}\n${placement.image}`, url: machinePath(machineId, `pane/conversation/image?${query.toString()}`) };
}

/** What a layer draws over: the terminal's grid and its rows, and its element once it is open. */
export interface ImageTerminal {
  readonly cols: number;
  readonly rows: number;
  readonly buffer: { readonly active: MarkerRows };
  readonly element?: HTMLElement | undefined;
  readonly scrollOffsetPixels?: number;
}

/**
 * The layer one terminal draws its images in: a box over `.xterm-screen`, clipped to it, that
 * takes no pointer events but on the images themselves: a click on one runs `onOpen` with its
 * placement (the pane opens it in the image viewer); a press there starts no terminal selection.
 * Read the rows when libghostty draws, not when a fetch completes: the latter paints only the
 * placements still wanted, so a picture cannot come back over a row written in the meantime.
 */
export class TerminalImageLayer {
  readonly loader: TerminalImageLoader;
  #layer: HTMLDivElement | null = null;
  #shown = new Map<string, HTMLDivElement>();
  /** what each drawn box shows now, for its click */
  #drawn = new WeakMap<HTMLDivElement, { placement: TerminalImagePlacement; image: LoadedImage; src: string }>();
  #inUse = new Set<string>();
  /** runs when an image drawn in the terminal is clicked */
  onOpen: PiPictures["open"] | null = null;
  #placements: TerminalImagePlacement[] = [];
  /** a marker link was written since the last reset: until then no row is read */
  #marked = false;
  #extra = 0;
  #resize: ResizeObserver | null = null;
  #disposed = false;

  constructor(
    private readonly term: ImageTerminal,
    private readonly source: (placement: TerminalImagePlacement) => TerminalImageSource | null,
    loader?: TerminalImageLoader,
  ) {
    this.loader = loader ?? new TerminalImageLoader();
    // an image that became ready, or may be asked for again, is drawn where it is wanted now
    this.loader.onChange = () => this.#render();
  }

  /** The OSC 8 handler's view of a link the stream opens or ends: a marker link makes the rows worth reading. */
  hyperlink(payload: string): void {
    const separator = payload.indexOf(";");
    if (separator !== -1 && payload.startsWith(TERMINAL_IMAGE_SCHEME, separator + 1)) this.#marked = true;
  }

  /** The cells moved by themselves (a resize, a reflow): what is drawn goes until the rows are read again. */
  clear(): void {
    this.#placements = [];
    this.#render();
  }

  /** Another pane, or a reset: nothing is drawn, and no row is read until a marker link comes again. */
  reset(): void {
    this.#marked = false;
    this.#placements = [];
    this.#render();
  }

  /** `first`: pi was discovered after its initial output; the OSC hook may have missed it. */
  update(first = false): void {
    if (this.#disposed || (!this.#marked && !first)) return;
    const rows = this.term.buffer.active;
    // Pixel scrolling may reveal the bottom of the preceding row, too.
    this.#extra = (this.term.scrollOffsetPixels ?? 0) > 0 && rows.viewportY > 0 ? 1 : 0;
    const screen = { cols: this.term.cols, rows: this.term.rows + this.#extra };
    const markers = screenMarkers({ viewportY: rows.viewportY - this.#extra, getLine: rows.getLine }, screen);
    // When Pi was reported late, the initial markers may already be in history.
    this.#marked ||= markers.cells.length > 0 || (first && rows.viewportY > 0);
    this.#placements = terminalImagePlacements(markers.cells, screen, markers.bare);
    this.#render();
  }

  /** The placements drawn now (for tests and diagnostics). */
  get placements(): readonly TerminalImagePlacement[] { return this.#placements; }

  #ensureLayer(): HTMLDivElement | null {
    if (this.#layer?.parentElement) return this.#layer;
    const screen = this.term.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!screen) return null;
    const layer = screen.ownerDocument.createElement("div");
    layer.className = "terminal-image-layer";
    layer.setAttribute("aria-hidden", "true");
    screen.appendChild(layer);
    this.#layer = layer;
    // a font or zoom change resizes the cells without a write
    this.#resize?.disconnect();
    this.#resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.#render());
    this.#resize?.observe(screen);
    return layer;
  }

  #render(): void {
    if (this.#disposed) return;
    const wanted = new Map<string, { placement: TerminalImagePlacement; source: TerminalImageSource }>();
    this.#inUse.clear();
    for (const placement of this.#placements) {
      const source = this.source(placement);
      if (!source || (!this.#inUse.has(source.key) && this.#inUse.size >= IMAGE_LIMITS.entries)) continue;
      this.#inUse.add(source.key);
      wanted.set(`${source.key}\n${placement.left}\n${placement.top}\n${placement.cols}\n${placement.rows}\n${placement.firstRow}`, { placement, source });
    }
    for (const [key, element] of this.#shown) {
      if (wanted.has(key)) continue;
      element.remove();
      this.#drawn.delete(element);
      this.#shown.delete(key);
    }
    if (wanted.size === 0) return;
    const layer = this.#ensureLayer();
    const screen = layer?.parentElement;
    if (!layer || !screen) return;
    const cellWidth = screen.clientWidth / this.term.cols, cellHeight = screen.clientHeight / this.term.rows;
    const offset = (this.term.scrollOffsetPixels ?? 0) - this.#extra * cellHeight;
    if (!(cellWidth > 0) || !(cellHeight > 0)) return;
    for (const [key, { placement, source }] of wanted) {
      const image = this.loader.get(source.key, source.url, placement.session, placement.digest, () => this.#inUse);
      if (!image) continue;
      let box = this.#shown.get(key);
      if (!box) {
        box = screen.ownerDocument.createElement("div");
        box.className = "terminal-image";
        const img = screen.ownerDocument.createElement("img");
        img.alt = "";
        img.draggable = false;
        img.decoding = "async";
        img.src = image.url;
        box.appendChild(img);
        // a press on the picture is the viewer's, not the start of a terminal selection
        box.addEventListener("mousedown", (event) => { if (event.button === 0) { event.preventDefault(); event.stopPropagation(); } });
        const opened = box;
        box.addEventListener("click", (event) => {
          const drawn = this.#drawn.get(opened);
          if (event.button !== 0 || !drawn || !this.onOpen) return;
          event.preventDefault();
          event.stopPropagation();
          this.onOpen({ ref: drawn.placement.ref, type: drawn.image.type, src: drawn.src });
        });
        layer.appendChild(box);
        this.#shown.set(key, box);
      }
      this.#drawn.set(box, { placement, image, src: source.url });
      box.dataset["ref"] = placement.ref;
      // cells: left, top, cols, rows, first and last visible row (tests and diagnostics read them)
      box.dataset["cells"] = [placement.left, placement.top, placement.cols, placement.rows, placement.firstRow, placement.lastRow].join(",");
      // the box is the visible rows; the image inside keeps the whole footprint's place
      box.style.left = `${placement.left * cellWidth}px`;
      box.style.top = `${placement.firstRow * cellHeight + offset}px`;
      box.style.width = `${placement.cols * cellWidth}px`;
      box.style.height = `${(placement.lastRow - placement.firstRow + 1) * cellHeight}px`;
      const img = box.firstElementChild as HTMLImageElement;
      img.style.top = `${(placement.top - placement.firstRow) * cellHeight}px`;
      img.style.width = `${placement.cols * cellWidth}px`;
      img.style.height = `${placement.rows * cellHeight}px`;
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.onOpen = null;
    this.#placements = [];
    this.#inUse.clear();
    for (const element of this.#shown.values()) element.remove();
    this.#shown.clear();
    this.#resize?.disconnect();
    this.#resize = null;
    this.#layer?.remove();
    this.#layer = null;
    this.loader.dispose();
  }
}

/** No OSC hook, buffer scan, cache or DOM in a shell or another agent's pane. Pi can start
 * after the terminal opens, and the pane list can report it after its first frame. */
export function watchPiImages(term: Pick<GhosttyTerminal, "parser" | "searchRevision"> & ImageTerminal, pane: string, agent: () => string | null, pictures: PiPictures) {
  const enabled = () => INLINE_MARKERS[agent() ?? ""] === true;
  let layer: TerminalImageLayer | null = null, hook: { dispose(): void } | null = null;
  let revision = -1, offset = 0, frame: number | null = null;
  let early = term.searchRevision !== 0;
  const start = (): TerminalImageLayer => {
    const current = new TerminalImageLayer(term, (placement) => terminalImageSource(pictures.machine, pane, placement), new TerminalImageLoader(undefined, pictures.request));
    current.onOpen = (image) => { if (enabled()) pictures.open(image); };
    // Leave OSC 8 to libghostty. The web and file link providers never open this scheme.
    hook = term.parser.registerOscHandler(8, (payload) => { current.hyperlink(payload); return false; });
    layer = current;
    return current;
  };
  const dispose = (): void => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    hook?.dispose();
    hook = null;
    layer?.dispose();
    layer = null;
    revision = -1;
  };
  if (enabled()) start();
  const draw = (): void => {
    if (!enabled()) { if (layer) dispose(); return; }
    if (layer && term.searchRevision === revision && offset === (term.scrollOffsetPixels ?? 0)) return;
    revision = term.searchRevision;
    offset = term.scrollOffsetPixels ?? 0;
    if (layer) layer.update(early);
    else start().update(true);
    early = false;
  };
  return {
    draw,
    moved(): void { revision = -1; },
    // Native touch scrolling does not need a terminal redraw. Read after its scroll handler.
    nativeScroll(): void {
      if (layer && frame === null) frame = requestAnimationFrame(() => { frame = null; draw(); });
    },
    resize(): void { revision = -1; layer?.clear(); },
    reset(): void { dispose(); early = false; if (enabled()) start(); },
    dispose,
  };
}
