import { GUI_VIEW_NAME, guiViewCommand } from "../../../packages/protocol/pi-visual.ts";
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import { Message, Receipt, TerminalWord } from "../../../packages/wire/v1.ts";
import type { Entered, Wire, Wired } from "../../../packages/api/terminals.ts";
import { bearerMatches, deviceAuthorizationValue, isSecureRequest } from "../services/access/auth.ts";
import { newStreamKey, streamCookie, streamKeys } from "../services/access/devices.ts";
import { canSendSecret, sameOrigin } from "../services/access/machine-security.ts";
import { parseJson, readCapped } from "../platform/remote-json.ts";
import { desktopBinding } from "../services/pi-visual/guacamole.ts";
import { localDesktopEnabled } from "../services/pi-visual/relay.ts";
import { GUI_VIEW_RUN_MS } from "../services/pi-visual/runs.ts";
import { personCaller } from "./browser-routes.ts";
import { directPeer } from "./machine-routes.ts";
import { stillDrives, type RouteRequest } from "./route-request.ts";

/** A command must stand alone. Only Pi's answer names the viewer, even for a bare `/gui view`. */
function command(text: string) {
  const said = guiViewCommand(text);
  return said && (said.worker === null || GUI_VIEW_NAME.test(said.worker)) ? said : null;
}
const matches = (said: { worker: string | null }, worker: string) => said.worker === null || said.worker.toLowerCase() === worker.toLowerCase();

/** A single admitted request, never a client-supplied viewer id, receipt id, or account-wide event stream. */
export function nextGuiView(route: RouteRequest, pc: string | null, pane: string) {
  const { request, ctx, permissions, access, url } = route;
  const { core: { gui, machines }, next, options, token, overTailnet, guiViewGrants } = ctx.services;
  if (!localDesktopEnabled() || access.level !== "full" || !stillDrives(route) || url.searchParams.has("watches") || !sameOrigin(request)
    || !pane || pane.length > 256 || !canSendSecret(request) && !overTailnet(directPeer(route), request.headers)) return;
  const connection = pc === null ? undefined : machines?.endpoint(pc);
  if (pc === null ? options.localFiles === false : pc === LOCAL_MACHINE || !connection || !machines?.piDesktop(pc)) return;
  const bridge = pc === null && options.bridgeOnly === true && ctx.peer.kind === "socket" && access.via === "token"
    && !request.headers.has("cookie") && bearerMatches(request, token);
  if (!bridge && !personCaller(route, { device: pc === null })) return;
  const own = pc === null ? next.localPane(pane) : pane;
  // A paired PC knows the id its request named, not a moved pane's new id. Don't grant that name on another pane.
  if (!own || own.length > 256 || own !== pane && (bridge || deviceAuthorizationValue(request))) return;
  // An unpaired browser (including local access) must never share the empty binding with another one.
  // A PC signs with its own device instead; the loopback forward does not retain cookies.
  const { deviceId } = permissions;
  const cookie = !bridge && ctx.peer.kind === "socket" && !deviceAuthorizationValue(request) && streamKeys(request).length === 0
    ? streamCookie(newStreamKey(), isSecureRequest(request)) : undefined;
  const origin = { binding: desktopBinding(request, deviceId, cookie), machine: pc ?? LOCAL_MACHINE, ...deviceId && { deviceId }, ...connection && { connection } };
  const grant = (worker: string): boolean => GUI_VIEW_NAME.test(worker) && localDesktopEnabled() && stillDrives(route)
    && (pc === null ? next.localPane(pane) === own : machines?.endpoint(pc) === connection && machines?.piDesktop(pc) === true)
    && guiViewGrants.record(origin, own, worker);

  let wire: Wire | undefined, current: () => boolean = () => false;
  const confirmed = (worker: string) => {
    if (wire && current() && grant(worker)) wire.send(JSON.stringify({ type: "gui-view", worker } satisfies TerminalWord));
  };
  const entered: Entered = (at, active) => {
    if (wire && active() && next.localPane(pane) === own) { current = active; gui.watch(confirmed, own, at); }
  };
  let waiting: Promise<string | undefined> | undefined;
  return {
    cookie, entered, grant,
    bind(client: Wire) { wire = client; },
    close() { wire = undefined; gui.forget(confirmed); },
    /** A log line can arrive while the pane is still confirming delivery. Reserve it, never grant early. */
    submitted(words: string, at: number) {
      const said = command(words), remaining = at + GUI_VIEW_RUN_MS - Date.now();
      if (!said || remaining <= 0 || request.signal.aborted || next.localPane(pane) !== own) return;
      waiting = new Promise((resolve) => {
        const abort = () => finish();
        const timer = setTimeout(abort, remaining).unref();
        const finish = (worker?: string) => {
          clearTimeout(timer);
          request.signal.removeEventListener("abort", abort);
          gui.forget(finish);
          resolve(worker && matches(said, worker) ? worker : undefined);
        };
        request.signal.addEventListener("abort", abort, { once: true });
        gui.watch(finish, own, at);
      });
    },
    async delivered(access: AbortSignal): Promise<string | undefined> {
      const worker = await waiting;
      return worker && !request.signal.aborted && !access.aborted && grant(worker) ? worker : undefined;
    },
  };
}

type View = ReturnType<typeof nextGuiView>;

/** A local runtime calls `entered` after its write. A remote one does the same on its PC. Require its
 * acknowledgement of an Enter on this wire too: neither a reconnect's byte count nor a page frame is input. */
export function guiTerminal(socket: Wired, view: View, remote: boolean): Wired {
  if (!remote && !view) return socket;
  let sent: number | undefined, typed = 0, ended = false;
  const enters: { bytes: number; until: number }[] = [];
  return {
    bind(wire) {
      view?.bind(wire);
      socket.bind(remote ? {
        send(message) {
          if (typeof message !== "string") return wire.send(message);
          let raw: unknown;
          try { raw = JSON.parse(message); } catch { return wire.send(message); }
          const word = TerminalWord.safeParse(raw).data;
          if (word?.type === "here") {
            sent = word.types ? word.typed ?? 0 : undefined;
            typed = sent ?? 0;
            enters.length = 0;
          }
          if (word?.type === "end") ended = true;
          if (word?.type === "typed" && sent !== undefined && word.bytes >= typed && word.bytes <= sent) typed = word.bytes;
          if (word?.type === "gui-view") {
            const index = enters.findIndex((enter) => enter.bytes <= typed && enter.until >= Date.now());
            if (!view || ended || index < 0) return;
            enters.splice(index, 1);
            if (!view.grant(word.worker)) return;
            return wire.send(JSON.stringify(word));
          }
          return wire.send(message);
        },
        close(code, reason) { ended = true; wire.close(code, reason); },
      } : wire);
    },
    message(message) {
      if (view && sent !== undefined && typeof message !== "string") {
        sent += message.length;
        if (message.includes(13)) {
          if (enters.length >= 8) enters.shift();
          enters.push({ bytes: sent, until: Date.now() + GUI_VIEW_RUN_MS });
        }
      }
      socket.message(message);
    },
    close(code) { ended = true; view?.close(); socket.close(code); },
  };
}

/** The PC's reply, not the request or an old saved `delivered`, vouches for a worker on this PC alone.
 * The proxy continues to pass only its usual headers. Neither credentials nor grants cross in the message. */
export async function guiMessage(view: View, request: Request, pass: () => Promise<Response>): Promise<Response> {
  const sent = view && readCapped(request.clone(), 8192).then((bytes) => Message.safeParse(parseJson(bytes)).data).catch(() => undefined);
  const answer = await pass();
  if (!answer.ok || !answer.headers.get("content-type")?.startsWith("application/json")) return answer;
  const raw = await readCapped(answer.clone(), 8192).then((bytes) => parseJson<unknown>(bytes)).catch(() => undefined);
  if (!raw || typeof raw !== "object" || !("guiView" in raw)) return answer;
  const receipt = Receipt.safeParse(raw).data, given = await sent;
  const said = given && !given.files.length && command(given.text);
  if (view && given && said && receipt?.result === "delivered" && receipt.request === given.request && receipt.guiView
    && matches(said, receipt.guiView) && !request.signal.aborted && view.grant(receipt.guiView)) {
    if (view.cookie) answer.headers.append("set-cookie", view.cookie);
    return answer;
  }
  // Never forward an unsolicited instruction to open a desktop. Leave all unrelated receipt fields intact.
  const { guiView: _unverified, ...rest } = raw;
  await answer.body?.cancel().catch(() => {});
  return Response.json(rest, { status: answer.status, headers: answer.headers });
}
