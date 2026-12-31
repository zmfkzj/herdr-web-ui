import { useEffect, useRef, useState } from "react";
import { Monitor, Users } from "lucide-react";
import type { PiGuiViewers, PiVisualWorkers, WorkerState } from "../../../../packages/protocol/pi-visual.ts";
import { useShown } from "../chat/task.tsx";
import { t } from "./words.ts";
import { fetchViewers, setPcDesktop, visualRequest, visualUrl } from "./api.ts";
import { DesktopViewer, type DesktopTarget } from "./DesktopViewer.tsx";
import "./PiVisual.css";

export function PiVisualTools({paneId,machineId,enabled}: {paneId:string;machineId:string;enabled:boolean}) {
  const visible=useShown(); const [open,setOpen]=useState(false);
  const [snapshot,setSnapshot]=useState<PiVisualWorkers|null>(null); const [error,setError]=useState("");
  const [viewers,setViewers]=useState<PiGuiViewers|null>(null);
  const [bridgeNote,setBridgeNote]=useState("");
  // the plain viewer (`null` target) or one running viewer of this Pi
  const [desktop,setDesktop]=useState<{target?:DesktopTarget}|null>(null); const previousSession=useRef<string|null>(null);
  useEffect(()=>{
    if(!open||!visible||!enabled) {setDesktop(null);setSnapshot(null);setViewers(null);return;}
    let timer: ReturnType<typeof setTimeout>, current: AbortController | undefined, alive = true;
    const poll=async()=>{
      const abort = current = new AbortController();
      const deadline = setTimeout(() => abort.abort(), 15_000);
      try {
        const value = await visualRequest<PiVisualWorkers>(visualUrl(machineId,paneId,"workers"),"GET",undefined,abort.signal);
        if (!alive) return;
        if (!value.session) throw new Error(t("Pi session changed; reopen visual tools"));
        if (previousSession.current !== value.session) { setDesktop(null); setViewers(null); }
        previousSession.current=value.session; setSnapshot(value); setError("");
        const found=await fetchViewers(machineId,paneId,value.session,abort.signal).catch(()=>null);
        if(alive) setViewers(found?.session === value.session ? found : null);
      } catch(err) {
        if(alive) {setError(err instanceof Error?err.message:"Pi unavailable");setSnapshot(null);setViewers(null);setDesktop(null);}
      } finally { clearTimeout(deadline); }
      if(alive) timer=setTimeout(()=>void poll(),2000);
    };
    void poll();return ()=>{alive=false;current?.abort();clearTimeout(timer);};
  },[open,visible,enabled,paneId,machineId]);
  const pcDesktop=async(enabled:boolean)=>{
    setBridgeNote("");
    try { const outcome=await setPcDesktop(machineId,enabled);
      setBridgeNote(outcome.enabled?t("Desktop viewing is on for this PC."):t("Desktop viewing is off for this PC."));
      setViewers(null); }
    catch(err) { setBridgeNote(err instanceof Error?err.message:"Pi unavailable"); }
  };
  const state=(value:WorkerState):string=>({running:t("Running"),done:t("Completed"),failed:t("Failed"),cancelled:t("Cancelled"),interrupted:t("Interrupted"),queued:t("Queued"),unknown:t("Unknown")})[value];
  const ready=viewers?.desktop.state==="ready";
  return <details className="pi-visual-tools" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><Users size={16} aria-hidden="true"/>{t("Pi workers and desktop")}</summary>
    {open && <div className="pi-visual-body">
      <p className="pi-visual-muted">{t("Original Pi · recorded orche state; refreshes while open")}</p>
      {error && <p role="alert">{error}</p>}
      {bridgeNote && <p className="pi-visual-muted">{bridgeNote}</p>}
      {!snapshot&&!error&&<p>{t("Loading…")}</p>}
      {snapshot && <>
        <div className="pi-desktop-form">
          <button type="button" className="btn" disabled={!enabled||(viewers!==null&&!ready)} onClick={()=>setDesktop({})}><Monitor size={16} aria-hidden="true"/>{t("Open private desktop")}</button>
          {/* a running viewer opens here at once after /gui view <name> from this app, otherwise with its password */}
          {ready&&viewers?.viewers.map(item=><button key={`${item.worker}:${item.pid}`} type="button" className="btn" disabled={!enabled} onClick={()=>setDesktop({target:{worker:item.worker,command:false}})}><Monitor size={16} aria-hidden="true"/>{t("{worker}'s desktop",{worker:item.worker})}</button>)}
        </div>
        {viewers&&!ready&&<p>{viewers.desktop.message}</p>}
        {viewers&&!ready&&viewers.desktop.action==="enable_pc"&&machineId!=="local"&&<p><button type="button" className="btn" onClick={()=>void pcDesktop(true)}>{t("Turn on desktop viewing for this PC")}</button></p>}
        {ready&&<p className="pi-visual-muted">{t("Run /gui view W1 in this pane (typed into the terminal or sent from the message box) to open that worker's desktop here at once.")}</p>}
        {ready&&machineId!=="local"&&<p><button type="button" className="btn" onClick={()=>void pcDesktop(false)}>{t("Turn off desktop viewing for this PC")}</button></p>}
        {!snapshot.workers.length&&<p>{t("No recorded orche jobs in this Pi branch.")}</p>}
        <div className="pi-worker-list">{snapshot.workers.map(worker=><article className="pi-worker" key={worker.job}>
          <header><strong>{worker.worker||worker.job}</strong><span>{worker.job} · {worker.role}</span><span className="pi-worker-state">{state(worker.state)}</span></header>
          <p>{worker.request}</p>
          <small>{[worker.model,worker.thinking,worker.lastTool].filter(Boolean).join(" · ")}</small>
          <small>{worker.started ? new Date(worker.started).toLocaleTimeString():""}{worker.ended ? ` → ${new Date(worker.ended).toLocaleTimeString()}`:""}</small>
          {worker.summary&&<details><summary>{t("Result")}</summary><p>{worker.summary}</p></details>}
          {!!worker.children.length&&<details><summary>{t("Recorded sub-workers")}</summary>{worker.children.map(child=><p key={child.id}>{child.id} · {child.role} · {child.model}</p>)}</details>}
        </article>)}</div>
        {snapshot.truncated&&<p>{t("Recent jobs only; complete history remains in Pi records.")}</p>}
        <p className="pi-visual-muted">{t("Use /orche commands for control; existing Pi approval rules are unchanged.")}</p>
      </>}
    </div>}
    {desktop&&snapshot&&enabled&&<DesktopViewer key={`${snapshot.session}:${desktop.target?.worker??""}`} paneId={paneId} machineId={machineId} session={snapshot.session} {...(desktop.target?{target:desktop.target}:{})} onClose={()=>setDesktop(null)}/>}
  </details>;
}
