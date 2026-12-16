import { machineFailure, machineLayoutReason } from "../services/machines/machine-profile.ts";
import { connectionData, type createCore, type SocketData } from "../core/index.ts";
import { bearerMatches, isSecureRequest } from "../services/access/auth.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { visualResponse, type PiVisualService } from "../services/pi-visual/service.ts";
import { desktopBinding, type DesktopTunnel } from "../services/pi-visual/guacamole.ts";
import type { GuiViewGrants } from "../services/pi-visual/grants.ts";
import type { RemoteDesktops } from "../services/pi-visual/relay.ts";
import { VisualError } from "../services/pi-visual/identity.ts";
import type { TailnetNodes } from "../services/access/tailnet-nodes.ts";
import type { AgentInstaller } from "../panes/agent-catalog-install.ts";
import type { EventStreamBudget } from "./machine-api.ts";
import type { RelayReceiptIds } from "../services/machines/machine-relay.ts";
import { admitRequest } from "./request-admission.ts";
import { directPeer, pcRoutes } from "./machine-routes.ts";
import type { ClientConnectionLog } from "./client-connection-log.ts";
import type { RequestLog } from "./request-log.ts";
import type { OrderSequence } from "../platform/order-sequence.ts";
import { DEFAULT_PORT, type SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { type DeviceMatch, type DeviceStore, newStreamKey, streamCookie, streamKeys } from "../services/access/devices.ts";
import type { PreferenceStore } from "../services/preferences.ts";
import type { SeenStore } from "../services/notify/seen.ts";
import type { TailnetIdentity, TailnetNode } from "../services/access/tailscale.ts";
import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { errorResponse, wordHerdrFailures } from "../herdr/worded-errors.ts";
import { requestOrigin, serveStatic, staticSite } from "./static.ts";
import { compressResponse } from "./compress.ts";
import type { ShellAgentLocator } from "../agents/shell-agents.ts";
import type { AgentDetector } from "../panes/agent-catalog-detect.ts";
import type { MoveService } from "../services/machines/runtime-move-service.ts";
import type { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import type { ApprovalHub } from "../approvals/hub.ts";
import type { LocalConfirms } from "../account/local-confirm.ts";
import type { PendingRedemption, PendingRedemptions } from "../account/pending.ts";
import type { KeyProofPairings } from "../account/key-proof.ts";
import type { AccountMailbox } from "../account/mailbox.ts";
import type { AccountMove } from "../account/account-move.ts";
import type { accountRowsFor } from "../account/account-row-source.ts";
import type { RelayService } from "../relay/service.ts";
import type { SystemSampler } from "../services/system-stats.ts";
import type { UsageAccountList } from "../services/usage/usage-account-list.ts";
import type { PeerUsageSync } from "../services/usage/usage-peer.ts";
import type { JoinNotices } from "../services/access/join-notices.ts";
import type { PiSessionReader } from "../agents/pi/pi-session-metadata.ts";
import type { HerdrSidebarConfig } from "../herdr-host/herdr-sidebar.ts";
import type { ServerOptions } from "./server-options.ts";
import type { CLIProxyRoutes } from "./cliproxy-routes.ts";
import type { UsageLoginService } from "../services/usage/usage-login.ts";
import type { UsageService } from "../services/usage/usage.ts";
import { handleVoiceRequest, type VoiceService } from "../services/voice.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";
import { deviceRoutes } from "./device-routes.ts";
import { runtimeRoutes, updateRoutes } from "./runtime-routes.ts";
import { moveSuggestionRoutes } from "./move-suggestion-routes.ts";
import { serviceRoutes, usageRoutes } from "./service-routes.ts";
import { healthRoutes } from "./health-routes.ts";
import { localRoutes } from "./local-routes.ts";
import { askedRoutes } from "./asked-routes.ts";
import { handlePortalRequest } from "../services/access/portal.ts";
import { handleAccountRequest } from "../account/routes.ts";
import { handleRelayRequest } from "../relay/routes.ts";
import { handleAlertWebhookRequest } from "../services/notify/alert-webhook.ts";
import { handlePushRequest } from "../services/notify/push-requests.ts";

type PortalStartup = { ok: true } | { ok: false; error: unknown };

export interface RequestServices {
  readonly runtimeMove: MoveService | null;
  readonly relay: RelayService;
  readonly relayReceiptIds: RelayReceiptIds;
  /** this server's route table (handleRequest), which a relay session hands each request it does not refuse itself */
  readonly dispatch: typeof handleRequest;
  readonly options: ServerOptions;
  readonly hostname: string;
  readonly token: string;
  readonly bridgeToken: string;
  /**
   * This server answers its connection server through a protected channel (bridge-channel.ts): the token its registration
   * names then opens nothing on any other listener, only through that channel's `channel` peer.
   */
  readonly bridgeChannel: boolean;
  readonly bootId: string;
  readonly devices: DeviceStore;
  /** the desktop app's per-launch secret for its own window (packages/protocol/machines.ts WINDOW_SECRET_ENV); empty when none */
  readonly windowSecret: string;
  /** the joins no window of this PC has seen yet (apps/host/services/access/join-notices.ts) */
  readonly joins: JoinNotices;
  readonly accountMailbox: AccountMailbox;
  readonly accountMove: AccountMove | null;
  readonly accountHolds: { enrolling(): boolean };
  /** the account safety log; null while OVIS_ACCOUNT_OPENS_ALL is off */
  /** Step 2 (S2-27): the wait after a start for rows not paired at this PC; null with the release flag off. */
  /** Step 2 (S2-25): the account-joined rows of this PC's relay identity; null with the release flag off. */
  readonly accountRows: ReturnType<typeof accountRowsFor> | null;
  readonly preferences: PreferenceStore;
  readonly herdrSidebar: HerdrSidebarConfig;
  /** `loginPath`: the request states a Tailscale login, so the PC's own login must be known, not merely cached as unknown */
  readonly identityOf: (grantPath: boolean, host: string | null, loginPath?: boolean) => Promise<TailnetIdentity>;
  readonly serveOnly: boolean;
  /** the tailnet nodes this PC keeps out (apps/host/services/access/tailnet-nodes.ts), and the WhoIs read that names a request's node */
  readonly tailnetNodes: TailnetNodes;
  readonly whoisNode: (address: string) => Promise<TailnetNode | null>;
  readonly portalGuards: () => { tokenSet: boolean; serveOnly: boolean };
  readonly shellAgents: ShellAgentLocator;
  readonly agentDetector: AgentDetector;
  readonly agentOffered: (kind: string, checkProfile?: boolean) => Promise<boolean>;
  readonly agentInstaller: AgentInstaller;
  readonly openCodeState: OpenCodePromptState;
  readonly approvals: ApprovalHub;
  readonly cliProxyRoutes: CLIProxyRoutes;
  readonly usageLogin: UsageLoginService;
  readonly usage: UsageService;
  readonly usageAccounts: UsageAccountList;
  readonly peerUsageSync?: PeerUsageSync;
  readonly systemSampler: SystemSampler | null;
  /** the state folder's fonts/, served to every device that may read this PC (apps/host/services/user-fonts.ts) */
  readonly fontsDir: string;
  readonly voice: VoiceService;
  readonly browserSnapshot: <S extends SessionSnapshot>(snapshot: S) => S;
  readonly core: ReturnType<typeof createCore>;
  readonly seen: SeenStore;
  readonly piReader: PiSessionReader;
  readonly orderSequence: OrderSequence;
  readonly clientConnectionLog: ClientConnectionLog;
  readonly requestLog: RequestLog;
  /** acts waiting for this PC's screen (apps/host/account/local-confirm.ts); only with the Step 2 release flag */
  readonly localConfirms?: LocalConfirms | undefined;
  /** releases `ovis recover` made since this start (apps/host/account/recovery.ts); only with the release flag */
  /** devices waiting for this PC's screen to approve their key (apps/host/account/pending.ts); only with the release flag */
  readonly pendingRedemptions?: PendingRedemptions | undefined;
  /** pairings that prove their key and wait for this PC's screen (apps/host/account/key-proof.ts); Linux with the flag only */
  readonly keyProofPairings?: KeyProofPairings | undefined;
  /**
   * Opens this PC's local confirm page in a browser on its own desktop, as `ovis confirm` does, so its port stays in no
   * answer (R8). False when no page listens or there is no desktop to open it on.
   */
  readonly openConfirmPage?: (() => Promise<boolean>) | undefined;
  /** the tailscale CLI /api/access reads and POST /api/access/tailscale/serve runs; unset, the one this PC has */
  readonly tailscaleBinary?: string | null | undefined;
  /** puts a waiting key on this PC's screen */
  readonly askScreenForKey?: ((entry: PendingRedemption) => void) | undefined;
  readonly portalStartupResult: PortalStartup | undefined;
  readonly portalStartup: Promise<PortalStartup>;
  /** the Pi visual tools: this PC's private desktops and image reviews (apps/host/services/pi-visual/service.ts) */
  readonly piVisual: PiVisualService;
  /** `/gui view <worker>` run from a browser here: that browser may then open the desktop it named (apps/host/services/pi-visual/grants.ts) */
  readonly guiViewGrants: GuiViewGrants;
  /** other PCs' private desktops, through their bridges (apps/host/services/pi-visual/relay.ts); null on a bridge */
  readonly remoteDesktops: RemoteDesktops | null;
  /** reached straight over Tailscale, though the URL says http: (private desktops, access.ts directTailnetRequest) */
  readonly overTailnet: (peer: string | null, headers: Headers) => boolean;
}

export interface ServerContext {
  requestIP(request: Request): { address: string } | null;
  timeout(request: Request, seconds: number): void;
  upgrade(request: Request, options: { headers?: Bun.HeadersInit; data: SocketData }): boolean;
  readonly port: number | undefined;
  /** `serverId`: the relay identity the device signed in to, which a `link` must name (docs/account.md). */
  /**
   * `channel`: the request came through this server's protected channel (bridge-channel.ts), to the listener it binds for
   * that alone. It is never a local connection, whatever address it comes from, and only a bearer token admits it.
   */
  readonly peer: { kind: "socket" } | { kind: "channel" } | { kind: "relay"; device: DeviceMatch; sessionId: string; serverId: string; key: string };
  readonly services: RequestServices;
  readonly relayBodyBudget?: EventStreamBudget | undefined;
  /**
   * The request came in on the machine profile's owner socket (`<state folder>/serve.sock`): set by the
   * server for that listener alone, never read from the request. Only there is a local owner of the profile.
   */
  readonly ownerSocket?: boolean;
  /**
   * The request came to the opt-in LAN HTTPS listener (apps/host/services/access/lan-https.ts), from a private IPv4 peer:
   * it gets in only with the token or a paired device, never as an open install, by the bridge token,
   * and its wrong tokens share one budget with every other peer there.
   */
  readonly lanHttps?: boolean;
}

/** the route groups in the order handleRequest asks them */
const ROUTE_GROUPS: readonly ((route: RouteRequest) => RouteAnswer | Promise<RouteAnswer>)[] = [
  piVisualGuards, pcRoutes, piVisualRoutes, deviceRoutes, updateRoutes, accountRoutes, serviceRoutes, usageRoutes, notifyRoutes, healthRoutes, runtimeRoutes, moveSuggestionRoutes,
  localRoutes, askedRoutes,
];

/**
 * Before any PC's route: a watching device reads no pane's Pi visual tools here or on another PC, nor a file through
 * a terminal image marker's `file:` ref (docs/terminal-images.md), which is a file read; and a private desktop's
 * socket (`/ws?pi_desktop_ticket=…`) opens here, never as a terminal.
 */
function piVisualGuards(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { pathname, searchParams } = route.url;
  if (route.readOnly) {
    const visualRead = /^\/api\/(?:machines\/[^/]+\/)?pane\/pi-visual\//.test(pathname);
    const fileImage = /^\/api\/(?:machines\/[^/]+\/)?pane\/conversation\/image$/.test(pathname) && (searchParams.get("ref") ?? "").startsWith("file:");
    if (visualRead || fileImage) {
      setRequestRoute("watch-refusal");
      return jsonResponse({ error: { code: "read_only", message: "this device can only watch" } }, 403);
    }
  }
  if (pathname === "/ws" && searchParams.has("pi_desktop_ticket")) return desktopSocket(route);
  return NO_ROUTE;
}

const PI_VISUAL_ROUTES = new Set(["workers", "viewers", "review", "review/open", "review/image", "desktop"]);

/** This PC's Pi visual tools (a PC's own, /api/machines/local/pane/pi-visual/…, is asked here once pcRoutes names it). */
function piVisualRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, url, pathname, ctx, permissions, readOnly, pairedDevice, bridgeAuthorized } = route;
  if (!pathname.startsWith("/api/pane/pi-visual/")) return NO_ROUTE;
  const { token, piVisual, guiViewGrants, overTailnet } = ctx.services;
  const { machines } = ctx.services.core;
  const endpoint = pathname.slice("/api/pane/pi-visual/".length);
  setRequestRoute(PI_VISUAL_ROUTES.has(endpoint) ? pathname : "/api/pane/pi-visual/:unknown");
  const { deviceId } = permissions;
  // a connection server asking for its own browser (a bridge's bearer, no browser cookie or
  // device): it checked that browser, its desktop switch and its /gui view grant already
  const relayed = pairedDevice === null && !request.headers.get("cookie") && /^bearer /i.test(request.headers.get("authorization") ?? "")
    && (bridgeAuthorized || (machines === null && token !== "" && bearerMatches(request, token)));
  const origin = { binding: desktopBinding(request, deviceId), machine: "local" };
  const encrypted = overTailnet(directPeer(route), request.headers);
  return piVisual.handle(request, url, readOnly, deviceId, relayed ? { relayed } : { relayed, encrypted, command: (paneId, worker) => {
    const grant = guiViewGrants.find(origin, paneId, worker);
    return grant && { worker: grant.worker, at: grant.at, consume: () => guiViewGrants.take(grant) };
  } });
}

/** A private desktop's socket: this PC's own (PiVisualService.take), or another PC's through its bridge (RemoteDesktops). */
async function desktopSocket(route: RouteRequest): Promise<Response | undefined> {
  const { request, url, headers, ctx, permissions, readOnly, bridgeAuthorized } = route;
  const { devices, piVisual, remoteDesktops } = ctx.services;
  setRequestRoute("/ws");
  if (!sameOrigin(request)) return new Response("invalid origin", { status: 403 });
  if (readOnly) return new Response("Private desktop requires an interactive device", { status: 403 });
  const { deviceId } = permissions;
  const ticketId = url.searchParams.get("pi_desktop_ticket") ?? "";
  const claimed = url.searchParams.get("machine_id");
  const data = (desktop: NonNullable<SocketData["desktop"]>, desktopRelease: () => void): SocketData =>
    connectionData({ ...permissions.terminalGrant(bridgeAuthorized), readOnly: false, desktop, desktopRelease });
  // the request log's correlation headers, and the subprotocol Guacamole's client asks for
  const desktopHeaders = new Headers(headers);
  desktopHeaders.set("sec-websocket-protocol", "guacamole");
  // a desktop switches to input on its own socket (PI_INPUT_OPCODE): only while its device may still give input
  const mayInteract = () => deviceId === undefined || devices.roleOf(deviceId) === "drive";
  try {
    // another PC's desktop: this server's own ticket, relayed through that PC's bridge
    const relayed = remoteDesktops?.take(ticketId, desktopBinding(request, deviceId));
    if (relayed) {
      if (claimed && claimed !== relayed.machine) throw new VisualError("desktop_ticket_expired", "Desktop ticket expired; reconnect", 403);
      const relay = await remoteDesktops!.open(relayed, mayInteract);
      if (ctx.upgrade(request, { headers: desktopHeaders, data: data(relay, () => relay.close()) })) return undefined;
      relay.close();
      return new Response("websocket upgrade required", { status: 426 });
    }
    if (claimed && claimed !== "local") throw new VisualError("desktop_ticket_expired", "Desktop ticket expired; reconnect", 403);
  } catch (error) { return visualResponse(error); }
  let desktop: DesktopTunnel | undefined;
  try {
    desktop = await piVisual.take(request, deviceId, mayInteract);
    const tunnel = desktop;
    if (ctx.upgrade(request, { headers: desktopHeaders, data: data(tunnel, () => piVisual.release(tunnel)) })) return undefined;
    piVisual.release(desktop);
  } catch (error) { if (desktop) piVisual.release(desktop); return visualResponse(error); }
  return new Response("websocket upgrade required", { status: 426 });
}

export async function handleRequest(request: Request, ctx: ServerContext): Promise<Response | undefined> {
  const { options, requestLog, portalStartupResult, portalStartup } = ctx.services;
  return requestLog.handle(request, async (headers) => {
    if (options.profile === "machine") wordHerdrFailures(machineFailure, machineLayoutReason);
    const startup = portalStartupResult ?? await portalStartup;
    if (!startup.ok) {
      setRequestRoute("startup");
      return compressResponse(request, errorResponse(startup.error));
    }
    const admitted = await admitRequest(request, headers, ctx);
    return compressResponse(request, admitted instanceof Response ? admitted : await dispatch(admitted));
  });
}

async function dispatch(route: RouteRequest): Promise<Response | undefined> {
  const { ctx, request, pathname, authenticated } = route;
  const { options } = ctx.services;
  // API reads can chain several bounded 10 s Herdr RPCs. Give the handler time to return
  // its JSON result or timeout instead of Bun closing the socket at its default 10 s idle
  // cutoff. Static files keep their default; streaming and long-operation routes override
  // this finite budget below, after access and origin checks have passed. Only a signed-in
  // request gets it: the routes open without sign-in (health, auth, pairing) keep the default,
  // so an unauthenticated client cannot hold idle sockets for a minute.
  if (pathname.startsWith("/api/") && authenticated) ctx.timeout(request, 60);

  // the route groups in the order their routes are tried: the first that answers is the answer. A group whose routes
  // do not match says so at once, so the request reaches its route without waiting a turn; only a group that answers
  // or asks a handler hands back a promise
  for (const routes of ROUTE_GROUPS) {
    const asked = routes(route);
    const answer = asked instanceof Promise ? await asked : asked;
    if (answer !== NO_ROUTE) return answer;
  }

  if (route.pathname.startsWith("/api/")) {
    return jsonResponse({ error: { code: "not_found", message: `unknown endpoint ${route.pathname}` } }, 404);
  }

  // static client - public even when the API is gated, so the login UI can load
  setRequestRoute("static");
  return (options.distDir === undefined ? serveStatic : staticSite(options.distDir))(route.pathname, request.headers.get("accept-encoding"), requestOrigin(request));
}

/** Portal, the account and the relay. */
function accountRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, access, ownWindow } = route;
  const { options, portalGuards } = ctx.services;
  if (pathname === "/api/portal" || pathname.startsWith("/api/portal/")) {
    return handlePortalRequest(request, pathname, options.portal, { port: ctx.port ?? DEFAULT_PORT, ...portalGuards() });
  }
  if (pathname.startsWith("/api/account/")) return handleAccountRequest(request, pathname, ctx, access);
  if (pathname === "/api/relay" || pathname.startsWith("/api/relay/")) {
    // the paired device that asks, when one does: a pairing code it starts or is handed goes with it (DeviceStore.revoke)
    return handleRelayRequest(request, pathname, ctx, route.permissions.deviceId ?? null, access.level === "full" && access.via === "local", ownWindow);
  }
  return NO_ROUTE;
}

/** CLIProxy, voice, and where alerts go: a webhook and push. */
function notifyRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, permissions } = route;
  const { cliProxyRoutes, voice } = ctx.services;
  const { push, alertWebhook } = ctx.services.core;
  if (pathname === "/api/cliproxy" || pathname.startsWith("/api/cliproxy/")) { ctx.timeout(request, 60); return cliProxyRoutes.handle(request); }
  // a long clip can keep a non-streaming provider silent past Bun's 10 s idle limit before the first line
  if (pathname === "/api/voice" || pathname.startsWith("/api/voice/")) { ctx.timeout(request, 180); return handleVoiceRequest(request, pathname, voice); }

  // Settings → Alerts → Also send to: one destination this PC also posts its alerts to (a watching device: none, above)
  if (pathname === "/api/alerts/webhook" || pathname === "/api/alerts/webhook/test") return (async () => {
    try { return (await handleAlertWebhookRequest(request, pathname, alertWebhook, permissions.alertOwner))!; } catch (error) { return errorResponse(error); }
  })();
  if (pathname === "/api/push" || pathname.startsWith("/api/push/")) return (async () => {
    try {
      // the subscription remembers its browser's stream keys, so that browser's own pairing is not
      // pushed to it whoever owns the subscription; a browser without one gets one here
      const presentedKeys = streamKeys(request);
      const issuedKey = presentedKeys.length === 0 && request.method === "POST" && pathname === "/api/push/subscribe" ? newStreamKey() : null;
      const answered = await handlePushRequest(request, pathname, push, permissions.alertOwner, issuedKey === null ? presentedKeys : [issuedKey]);
      if (answered && issuedKey !== null && answered.ok) answered.headers.append("set-cookie", streamCookie(issuedKey, isSecureRequest(request)));
      if (answered) return answered;
    } catch (error) {
      return errorResponse(error);
    }
    return NO_ROUTE;
  })();
  return NO_ROUTE;
}
