import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { Pane } from "../../../../packages/wire/v1-first.ts";
import { later } from "../later.ts";
import type { Sent } from "../outbox.ts";
import type { PcView } from "../pc.ts";
import { APP, PAGE, SERVED } from "../way.ts";
import { belongs, visualScope, type VisualScope } from "./scope.ts";

// No viewer, styles, translations, or Guacamole in the initial chat and terminal chunks.
const useTools = later(() => import("./events.tsx"));
const useImage = later(() => import("./ImageReview.tsx"));
export interface ReviewPlace { pc: PcView; scope: VisualScope; blocked: boolean }
export const ReviewIn = createContext<ReviewPlace | null>(null);
export function placeFor(pc: PcView, pane: Pane, blocked = false): ReviewPlace | null {
  const scope = visualScope(pc, pane, SERVED && !APP && PAGE === null);
  return scope && { pc, scope, blocked };
}

export type PiSignal = { address: string; pane: string } & (
  | { worker: string; request?: string; run?: string }
  | { src: string; name: string; ref: string; type: string }
);

export function PiTools({ place, terminal = false, sent }: { place: ReviewPlace | null; terminal?: boolean; sent?: Sent | undefined }) {
  return place && <ForPane key={place.scope.key} place={place} terminal={terminal} sent={sent} />;
}

/** Listen before the lazy part comes: even the first click in a terminal must open its picture. */
function ForPane({ place, terminal, sent }: { place: ReviewPlace; terminal: boolean; sent: Sent | undefined }) {
  const [signal, receive] = useState<PiSignal | null>(null), part = useTools(!terminal || !!signal);
  useLayoutEffect(() => {
    const hear = (event: Event) => {
      const detail = (event as CustomEvent<PiSignal>).detail;
      if (document.hidden || !belongs(place.scope, detail)) return;
      if ((event.type === "ovis-pi-gui-view") !== ("worker" in detail)) return;
      receive(detail);
    };
    window.addEventListener("ovis-pi-gui-view", hear);
    if (terminal) window.addEventListener("ovis-pi-image", hear);
    return () => {
      window.removeEventListener("ovis-pi-gui-view", hear);
      window.removeEventListener("ovis-pi-image", hear);
    };
  }, [place.scope.key, terminal]);
  return part && <part.Events place={place} terminal={terminal} sent={sent} signal={signal} />;
}

/** Both the full-window viewer and a file's own toolbar have this action. Keep the exact slide it opened on. */
export function useReview(src: string | null, name: string, look: string, close?: () => void): { action?: ReactNode; dialog?: ReactNode } {
  const place = useContext(ReviewIn), part = useImage(!!place && !!src);
  const [opened, setOpened] = useState<{ key: string; src: string; name: string } | null>(null);
  if (opened && (place?.scope.key !== opened.key || opened.src !== src)) setOpened(null);
  if (!part || !place || !src || !part.canReview(place.scope, src)) return {};
  const { key } = place.scope;
  if (opened && opened.key === key && opened.src === src) return {
    dialog: <part.ImageReview key={key} place={place} image={opened} onClose={() => { setOpened(null); close?.(); }} />,
  };
  return { action: <part.ReviewButton look={look} open={() => setOpened({ key, src, name })} /> };
}
