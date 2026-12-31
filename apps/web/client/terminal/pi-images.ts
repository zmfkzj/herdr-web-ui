import type { PiPictures } from "../../../../packages/terminal/index.ts";
import type { VisualScope } from "../pi-visual/scope.ts";

/** Use the same validated PC and pane as the viewer. `pc` in the terminal's typing
 * options is a legacy history key, not an address. Only the server uses `paneId`;
 * the event and the viewer belong to the stable v1 pane even after a move. */
export function piPictures({ address, machineId, pane, paneId }: VisualScope, request: PiPictures["request"]): PiPictures {
  return {
    machine: machineId, paneId, request,
    open({ ref, type, src }) {
      // A file marker is not permission to fall back to an unrestricted file read. Both
      // kinds keep the same session- and digest-bound URL that supplied the inline image.
      const file = ref.startsWith("file:") ? ref.slice(5).split(/[/\\]/).pop() : null;
      const name = file || `image.${type === "image/jpeg" ? "jpg" : type.slice(6)}`;
      window.dispatchEvent(new CustomEvent("ovis-pi-image", { detail: { address, pane, ref, type, src, name } }));
    },
  };
}
