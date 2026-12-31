import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { Entity, Pane } from "../../packages/wire/v1-first.ts";
import { BTN } from "../../apps/web/client/buttons.ts";
import { Drafts } from "../../apps/web/client/drafts.ts";
import type { ModelControl } from "../../apps/web/client/model.tsx";
import type { PcView } from "../../apps/web/client/pc.ts";
import { PiTools, placeFor } from "../../apps/web/client/pi-visual/lazy.tsx";
import { learn } from "../../apps/web/client/words.ts";
import "../../apps/web/client/style.css";

// Chat words are composed from the client's dictionary as its modules load.
const [drafts] = await Promise.all([Drafts.open(), learn()]);
const [{ Composer }, { ImageReview }] = await Promise.all([
  import("../../apps/web/client/composer.tsx"), import("../../apps/web/client/pi-visual/ImageReview.tsx"),
]);

// Use different ids for the chat draft and the Pi HTTP routes, as a restored pane can.
const pane: Pane = {
  kind: "pane", id: "w1:p1", own: "p1", term: "fixture-term", title: "Pi", agent: { id: "pi", name: "Pi" }, folder: "/fixture", status: "idle",
};
const pc: PcView = {
  id: null, address: "", name: "Fixture PC", connection: "live", brief: false, seen: Date.now(), watch: false,
  entities: new Map<string, Entity>([
    ["pc", { kind: "pc", name: "Fixture PC", runtime: "herdr", version: null, run: "fixture-run", problem: null, workspaces: [] }],
    [`pane:${pane.id}`, pane],
  ]),
};
drafts.follow([pc]);
const model: ModelControl = {
  at: "", runs: {}, program: null, changing: null, asks: () => false, trouble: null, known: true, open: null, look: () => {}, change: async () => {},
};
const root = document.getElementById("root")!;
const image = { src: root.dataset["image"]!, name: "fixture.png" };

function Fixture() {
  const [review, setReview] = useState(false), [box, setBox] = useState(true), [sent, setSent] = useState(0);
  const place = placeFor(pc, pane, !box);
  if (!place) throw new Error("The fixture must be an interactive Pi pane");
  return <main style={{ padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
    <h1>Pi visual integration fixture</h1>
    <PiTools place={place} />
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
      <button type="button" className={BTN} onClick={() => setReview(true)}>Review fixture image</button>
      <label><input type="checkbox" checked={box} onChange={e => setBox(e.target.checked)} /> Message box available</label>
      <output>Messages sent: {sent}</output>
    </div>
    {box && <Composer address={pc.address} pane={pane} front seen live unsaid earlier={undefined}
      draftKey={`${pc.address}|${pane.id}`} drafts={drafts} model={model} asked={undefined} lacks={null} lost={[]}
      conversation={() => "original-pi"} send={async () => setSent(n => n + 1)} holds={() => async () => false}
      recovers={async () => {}} returned={() => {}} />}
    {review && <ImageReview place={place} image={image} onClose={() => setReview(false)} />}
  </main>;
}
createRoot(root).render(<Fixture />);
