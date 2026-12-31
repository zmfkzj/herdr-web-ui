import { draftBehind, isCommand, MOST } from "../chat/comments.ts";
import { draftsFor } from "../drafts.ts";
import { questionIn } from "../pcs.ts";
import type { ReviewPlace } from "./lazy.tsx";
import { visualScope } from "./scope.ts";

const UNAVAILABLE = "The message box is not available right now.";

/** A question's answer and a command are not safe places for feedback. Nor is a draft waiting to send when its files arrive. */
function messageBox({ pc, blocked, scope }: ReviewPlace) {
  const { address, pane } = scope, drafts = draftsFor(pc), key = `${address}|${pane}`, current = pc.entities.get(`pane:${pane}`);
  if (blocked || !drafts || drafts.leaves || drafts.comes(key) || drafts.lacks(key) || questionIn(pc, pane)
      || current?.kind !== "pane" || visualScope(pc, current, true)?.key !== scope.key) throw new Error(UNAVAILABLE);
  const draft = drafts.of(key);
  if (draft.to !== undefined || isCommand(draft.text)) throw new Error(UNAVAILABLE);
  return { drafts, key, draft };
}

/** Bind the upload to one run, but append to the latest draft: another window may have added text or files. */
export function feedbackFor(place: ReviewPlace) {
  const { drafts, key } = messageBox(place), stays = drafts.stays(key);
  return (current: ReviewPlace, text: string): void => {
    const now = messageBox(current);
    if (!stays() || now.drafts !== drafts || now.key !== key || current.scope.key !== place.scope.key) throw new Error(UNAVAILABLE);
    const next = draftBehind(now.draft, text);
    if (next.text.length > MOST) throw new Error("Too long for the message draft");
    drafts.put(key, next);
    drafts.reveal.add(drafts.of(key));
  };
}
