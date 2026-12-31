import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import { connectionData, type SocketData } from "../core/index.ts";
import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { auditConnection } from "../services/access/audit-log.ts";
import { bearerMatches } from "../services/access/auth.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { desktopBinding } from "../services/pi-visual/guacamole.ts";
import { VisualError } from "../services/pi-visual/identity.ts";
import { visualResponse } from "../services/pi-visual/service.ts";
import { directPeer } from "./machine-routes.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const VISUAL_PATHS = new Set([
  "/api/pane/pi-visual/workers", "/api/pane/pi-visual/viewers", "/api/pane/pi-visual/desktop",
  "/api/pane/pi-visual/review", "/api/pane/pi-visual/review/open", "/api/pane/pi-visual/review/image",
]);

/** After pcRoutes has translated /api/machines/local/...; the same admission rules cover either spelling. */
export function piVisualRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, url, pathname, ctx, permissions, pairedDevice, access } = route;
  if (!VISUAL_PATHS.has(pathname)) return NO_ROUTE;
  setRequestRoute(pathname);
  const { options, token, piVisual, guiViewGrants, overTailnet } = ctx.services;
  // A herdr-core machine's panes live elsewhere: never borrow this host's disk, /proc or guacd for them.
  if (options.localFiles === false) return jsonResponse({ error: { code: "unsupported", message: "Pi visual tools require a server on the PC running Pi" } }, 501);
  const { deviceId, readOnly } = permissions;
  // Only a private bridge's own bearer may vouch for a command. A paired PC now uses its device credential:
  // it must have sent the command to this PC over its own terminal, just like a browser here.
  const relayed = options.bridgeOnly === true && ctx.peer.kind === "socket" && access.level === "full" && access.via === "token"
    && pairedDevice === null && !request.headers.has("cookie") && bearerMatches(request, token);
  if (relayed) return piVisual.handle(request, url, readOnly, deviceId, { relayed });
  return piVisual.handle(request, url, readOnly, deviceId, {
    relayed, encrypted: pathname === "/api/pane/pi-visual/desktop" && overTailnet(directPeer(route), request.headers),
    command(paneId, worker) {
      const origin = { binding: desktopBinding(request, deviceId), machine: LOCAL_MACHINE };
      const grant = guiViewGrants.find(origin, paneId, worker);
      return grant && { worker: grant.worker, at: grant.at, consume: () => guiViewGrants.take(grant) };
    },
  });
}

/** A ticket always names a private desktop, never a terminal (including one on another PC). */
export function desktopSocketRoute(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  return route.pathname === "/ws" && route.url.searchParams.has("pi_desktop_ticket") ? desktopSocket(route) : NO_ROUTE;
}

async function desktopSocket(route: RouteRequest): Promise<Response | undefined> {
  const { request, url, ctx, permissions } = route;
  const { piVisual, remoteDesktops, auditLog } = ctx.services;
  setRequestRoute("/ws");
  if (!sameOrigin(request)) return new Response("invalid origin", { status: 403 });
  const mayInteract = () => stillDrives(route);
  if (!mayInteract()) return new Response("Private desktop requires an interactive device", { status: 403 });
  const { deviceId } = permissions;
  const id = url.searchParams.get("pi_desktop_ticket") ?? "";
  const claimed = url.searchParams.get("machine_id");
  const headers = new Headers(route.headers);
  // A PC's loopback forward can carry frames without negotiating a subprotocol. A browser asks for Guacamole.
  if (request.headers.get("sec-websocket-protocol")?.split(",").some((p) => p.trim() === "guacamole")) headers.set("sec-websocket-protocol", "guacamole");
  let release: (() => void) | undefined;
  try {
    const relayed = remoteDesktops?.take(id, desktopBinding(request, deviceId));
    if (claimed && claimed !== (relayed?.machine ?? LOCAL_MACHINE)) throw new VisualError("desktop_ticket_expired", "Desktop ticket expired; reconnect", 403);
    let desktop: NonNullable<SocketData["desktop"]>;
    if (relayed && remoteDesktops) {
      const relay = await remoteDesktops.open(relayed, mayInteract);
      desktop = relay;
      release = () => relay.close();
    } else {
      const tunnel = await piVisual.take(request, deviceId, mayInteract);
      desktop = tunnel;
      release = () => piVisual.release(tunnel);
    }
    request.signal.throwIfAborted();
    const data = connectionData({
      ...permissions.terminalGrant(), desktop, desktopRelease: release,
      ...(ctx.peer.kind === "relay" && ctx.peer.device.id === deviceId && ctx.peer.key ? { provedKey: ctx.peer.key } : {}),
    });
    if (ctx.upgrade(request, { headers, data: auditConnection(data, auditLog, route.actor) })) return undefined;
    release();
    return new Response("websocket upgrade required", { status: 426 });
  } catch (error) {
    release?.();
    return visualResponse(error);
  }
}
