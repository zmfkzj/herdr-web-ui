import { useEffect, useRef, useState } from "react";
import { GUI_VIEW_NAME, guiViewCommand } from "../../../../packages/protocol/pi-visual.ts";
import { later } from "../later.ts";
import type { Sent } from "../outbox.ts";
import { runOf } from "../run.ts";
import { reviewInput, type GalleryImage } from "./api.ts";
import { DesktopViewer, type DesktopTarget } from "./DesktopViewer.tsx";
import { ReviewIn, type PiSignal, type ReviewPlace } from "./lazy.tsx";
import { PiVisualTools } from "./PiVisualTools.tsx";
import { belongs } from "./scope.ts";
import { t } from "./words.ts";

const usePicture = later(() => import("../chat/picture.tsx"));

/** Mounted only for the visible face. `sent` is a receipt for this chat's own send, not a replay of the shared outbox. */
export function Events({ place, terminal, sent, signal }: { place: ReviewPlace; terminal: boolean; sent: Sent | undefined; signal: PiSignal | null }) {
  const { scope } = place, { machineId, paneId } = scope;
  const [image, show] = useState<GalleryImage | null>(null), picture = usePicture(!!image);
  const [target, open] = useState<DesktopTarget | null>(null), seen = useRef<string | null>(null);
  useEffect(() => {
    if (!signal || document.hidden || !belongs(scope, signal)) return;
    if ("worker" in signal) {
      if (typeof signal.worker !== "string" || !GUI_VIEW_NAME.test(signal.worker)) return;
      if (signal.request) {
        if (signal.request !== sent?.request || signal.run !== runOf(place.pc) || sent.what.kind !== "message") return;
        const command = guiViewCommand(sent.what.text);
        if (!command || (command.worker && command.worker.toLowerCase() !== signal.worker.toLowerCase())) return;
      }
      open((last) => last?.worker === signal.worker ? last : { worker: signal.worker, command: true });
    } else if (terminal && typeof signal.src === "string" && typeof signal.name === "string") {
      const input = reviewInput(signal.src, scope, location.origin);
      if (input && "sessionId" in input && new URL(signal.src, location.origin).searchParams.get("ref") === signal.ref) {
        show({ src: signal.src, name: signal.name || t("Attached image") });
      }
    }
  }, [signal]);
  useEffect(() => {
    if (!sent || sent.state !== "delivered" || sent.request === seen.current || sent.what.kind !== "message" || sent.what.run !== runOf(place.pc) || !belongs(scope, sent)) return;
    seen.current = sent.request;
    const command = guiViewCommand(sent.what.text);
    // An older bridge may only acknowledge the message. It cannot tell us which desktop a bare command chose.
    if (command?.worker && GUI_VIEW_NAME.test(command.worker) && !document.hidden) open((last) => last ?? { ...command, command: true });
  }, [sent, scope.key]);
  return <>
    {!terminal && <PiVisualTools machineId={machineId} paneId={paneId} enabled />}
    {target && <DesktopViewer key={target.worker} machineId={machineId} paneId={paneId} session={null} target={target} onClose={() => open(null)} />}
    {image && picture && <ReviewIn.Provider value={place}><picture.Viewer {...image} file={image.src} close={() => show(null)} /></ReviewIn.Provider>}
  </>;
}
