import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { MessageSquare, Minus, Plus, X } from "lucide-react";
import { rectangle, MAX_ANNOTATIONS, type ImageAnnotation, type ImageReviewDocument } from "../../../../packages/protocol/pi-visual.ts";
import { useBack } from "../back.ts";
import { feedbackFor } from "./feedback.ts";
import { lead } from "../go.ts";
import { uuid } from "../outbox.ts";
import { linkTo } from "../pcs.ts";
import { checkSession, feedbackText, openReview, reviewInput, uploadPaneImage, visualRequest, visualUrl, type GalleryImage } from "./api.ts";
import type { ReviewPlace } from "./lazy.tsx";
import type { VisualScope } from "./scope.ts";
import { t } from "./words.ts";
import "./PiVisual.css";

export const canReview = (scope: VisualScope, src: string): boolean => reviewInput(src, scope, location.origin) !== null;
export function ReviewButton({ look, open }: { look: string; open: () => void }) {
  return <button type="button" className={look} aria-label={t("Image comments")} title={t("Image comments")} aria-haspopup="dialog" onClick={open}><MessageSquare size={16} /></button>;
}

export function ImageReview({ place, image, onClose }: { place: ReviewPlace; image: GalleryImage; onClose: () => void }) {
  const { scope } = place, { machineId, paneId } = scope, latest = useRef(place);
  latest.current = place;
  const commentId = useId(), surface = useRef<HTMLDivElement>(null), picture = useRef<HTMLImageElement>(null);
  const abort = useRef<AbortController>(null);
  const [doc,setDoc]=useState<ImageReviewDocument|null>(null),[notes,setNotes]=useState<ImageAnnotation[]>([]);
  const [selected,setSelected]=useState<string|null>(null),[zoom,setZoom]=useState(1),[dirty,setDirty]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [dimensions,setDimensions]=useState({width:1000,height:1000});
  const [preview,setPreview]=useState<ReturnType<typeof rectangle>|null>(null);
  const pointer=useRef<{id:number;from:{x:number;y:number}}|null>(null),alive=useRef(true),lock=useRef(false);
  const close = () => {
    if (lock.current || (dirty && !window.confirm(t("Discard unsaved image comments?")))) return false;
    onClose();
  };
  useBack(close);
  useEffect(() => {
    alive.current = true;
    const controller = abort.current = new AbortController();
    void openReview(scope, image, controller.signal).then((value) => {
      if (!controller.signal.aborted) { setDoc(value); setNotes(value.annotations); }
    }, (error) => {
      if (!controller.signal.aborted) setError(error instanceof Error ? t(error.message) : t("Image unavailable"));
    });
    return () => { alive.current = false; controller.abort(); };
  }, [scope.key, image.src]);
  const change=(next:ImageAnnotation[])=>{setNotes(next);setDirty(true);setNotice("");};
  const add=(area:ReturnType<typeof rectangle>)=>{
    if(notes.length>=MAX_ANNOTATIONS||busy)return;
    const item:ImageAnnotation={id:uuid(),...area,text:"",resolved:false};change([...notes,item]);setSelected(item.id);
  };
  const point=(event:ReactPointerEvent<SVGSVGElement>)=>{const bounds=event.currentTarget.getBoundingClientRect();return {x:Math.min(1,Math.max(0,(event.clientX-bounds.left)/bounds.width)),y:Math.min(1,Math.max(0,(event.clientY-bounds.top)/bounds.height))};};
  const down=(event:ReactPointerEvent<SVGSVGElement>)=>{
    if(busy||!doc||event.button!==0||pointer.current)return;event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current={id:event.pointerId,from:point(event)};setPreview(rectangle(pointer.current.from,pointer.current.from));
  };
  const move=(event:ReactPointerEvent<SVGSVGElement>)=>{if(pointer.current?.id===event.pointerId)setPreview(rectangle(pointer.current.from,point(event)));};
  const up=(event:ReactPointerEvent<SVGSVGElement>)=>{
    if(pointer.current?.id!==event.pointerId)return;
    if(event.type!=="pointercancel") {const area=rectangle(pointer.current.from,point(event));add(area.width<0.005&&area.height<0.005?{...area,width:0,height:0}:area);}
    pointer.current=null;setPreview(null);
  };
  const persist=async():Promise<ImageReviewDocument>=>{
    if(!doc)throw new Error(t("Image unavailable"));
    const value=await visualRequest<ImageReviewDocument>(visualUrl(machineId,paneId,"review",{session:doc.session,id:doc.id}),"PUT",{revision:doc.revision,annotations:notes},abort.current!.signal);
    if (value.session !== doc.session || value.id !== doc.id) throw new Error(t("Pi session changed; reopen visual tools"));
    if(alive.current){setDoc(value);setDirty(false);}return value;
  };
  const save=async()=>{
    if(lock.current)return;lock.current=true;setBusy(true);setError("");
    try{await persist();if(alive.current)setNotice(t("Saved"));}catch(err){if(alive.current)setError(err instanceof Error?err.message:t("Save failed"));}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  };
  const feedback=async()=>{
    if(lock.current||!doc)return;lock.current=true;setBusy(true);setError("");
    try {
      if(!notes.some(n=>!n.resolved&&n.text.trim()))throw new Error(t("Add a comment before creating feedback."));
      const append = feedbackFor(latest.current), signal = abort.current!.signal;
      const value=dirty?await persist():doc;const source=picture.current;
      if(!source?.complete||!source.naturalWidth||!source.naturalHeight)throw new Error(t("Image unavailable"));
      if(source.naturalWidth*source.naturalHeight>100_000_000)throw new Error(t("Image is too large to annotate."));
      const scale=Math.min(1,4096/Math.max(source.naturalWidth,source.naturalHeight));
      const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(source.naturalWidth*scale));canvas.height=Math.max(1,Math.round(source.naturalHeight*scale));
      const ctx=canvas.getContext("2d");if(!ctx)throw new Error(t("Image unavailable"));ctx.drawImage(source,0,0,canvas.width,canvas.height);
      const color=getComputedStyle(surface.current!).getPropertyValue("--accent").trim();ctx.strokeStyle=color;ctx.fillStyle=color;
      const radius=Math.max(10,Math.min(28,canvas.width/70));ctx.lineWidth=Math.max(2,radius/5);ctx.font=`bold ${radius}px sans-serif`;
      for(const [index,note] of notes.entries()){
        if(note.resolved)continue;const x=note.x*canvas.width,y=note.y*canvas.height;
        if(note.width||note.height)ctx.strokeRect(x,y,note.width*canvas.width,note.height*canvas.height);
        const cx=Math.min(canvas.width-radius,Math.max(radius,x)),cy=Math.min(canvas.height-radius,Math.max(radius,y));
        ctx.beginPath();ctx.arc(cx,cy,radius,0,Math.PI*2);ctx.fill();ctx.fillStyle=getComputedStyle(surface.current!).getPropertyValue("--bg").trim();ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(String(index+1),cx,cy);ctx.fillStyle=color;
      }
      const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error(t("Image unavailable"))),"image/png"));
      await checkSession(machineId, paneId, value.session, signal);
      if (!alive.current) return;
      const path = await uploadPaneImage(paneId, blob, `review-${value.id.slice(0, 12)}.png`, machineId, signal);
      await checkSession(machineId, paneId, value.session, signal);
      if (!alive.current) return;
      const current = latest.current;
      append(current, feedbackText(value, path, notes, t("Please revise the marked image using these comments:")));
      onClose();
      lead(linkTo(current.pc, scope.pane, ""), true);
    }catch(err){if(alive.current)setError(err instanceof Error?t(err.message):t("Save failed"));}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  };
  const patch=(id:string,fields:Partial<ImageAnnotation>)=>change(notes.map(n=>n.id===id?{...n,...fields}:n));
  const overlay=(area:ReturnType<typeof rectangle>,label:string,key:string,resolved=false)=>{
    const {width:w,height:h}=dimensions, radius=Math.max(10,Math.min(w,h)/40);
    const x=Math.min(w-radius,Math.max(radius,area.x*w)), y=Math.min(h-radius,Math.max(radius,area.y*h));
    return <g key={key} className={resolved?"is-resolved":undefined}>
      {!!(area.width||area.height)&&<rect x={area.x*w} y={area.y*h} width={area.width*w} height={area.height*h} vectorEffect="non-scaling-stroke"/>}
      <circle cx={x} cy={y} r={radius}/><text x={x} y={y} style={{fontSize:radius*1.2}} textAnchor="middle" dominantBaseline="central">{label}</text>
    </g>;
  };
  return <Dialog.Root open disablePointerDismissal onOpenChange={(open) => { if (!open) close(); }}>
    <Dialog.Portal><Dialog.Backdrop className="pi-visual-scrim"/><Dialog.Popup className="still pi-visual-modal pi-review" ref={surface} finalFocus={!busy}>
    <header><Dialog.Title>{t("Image comments")}</Dialog.Title><span className="pi-visual-muted">{doc?.name??image.name}</span><button type="button" className="icon-button" disabled={busy} onClick={close} aria-label={t("Close")}><X aria-hidden="true"/></button></header>
    <div className="pi-review-toolbar">
      <button type="button" className="icon-button" onClick={()=>setZoom(z=>Math.max(1,z-0.5))} aria-label={t("Zoom out")}><Minus aria-hidden="true"/></button><span>{Math.round(zoom*100)}%</span>
      <button type="button" className="icon-button" onClick={()=>setZoom(z=>Math.min(4,z+0.5))} aria-label={t("Zoom in")}><Plus aria-hidden="true"/></button>
      <button type="button" className="btn" disabled={!doc||busy||notes.length>=MAX_ANNOTATIONS} onClick={()=>add({x:0.5,y:0.5,width:0,height:0})}>{t("Add center comment")}</button>
      <button type="button" className="btn" disabled={!doc||busy||!dirty} onClick={()=>void save()}>{t("Save")}</button>
      <button type="button" className="btn" disabled={!doc||busy} onClick={()=>void feedback()}><MessageSquare size={16} aria-hidden="true"/>{t("Create feedback draft")}</button>
    </div>
    <p className="pi-visual-muted">{t("Click to pin, drag to select an area. Feedback is added to the draft, never sent automatically.")}</p>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!doc&&!error&&<p>{t("Loading…")}</p>}
    {doc&&<div className="pi-review-grid"><div className="pi-review-stage"><div className="pi-review-image" style={{width:`${zoom*100}%`}}>
      <img ref={picture} src={visualUrl(machineId,paneId,"review/image",{session:doc.session,id:doc.id})} alt={doc.name} draggable={false} onLoad={event=>setDimensions({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight})} onError={()=>setError(t("Image unavailable"))}/>
      <svg viewBox={`0 0 ${dimensions.width} ${dimensions.height}`} preserveAspectRatio="none" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label={t("Image annotation area")}>
        {notes.map((note,index)=>overlay(note,String(index+1),note.id,note.resolved))}{preview&&overlay(preview,"+","preview")}
      </svg>
    </div></div><div className="pi-review-comments">{notes.map((note,index)=><article key={note.id} className={selected===note.id?"is-selected":undefined}>
      <label htmlFor={`${commentId}-${note.id}`}>{t("Comment {n}",{n:index+1})}</label><textarea id={`${commentId}-${note.id}`} className="input" value={note.text} maxLength={4000} disabled={busy} onFocus={()=>setSelected(note.id)} onChange={e=>patch(note.id,{text:e.target.value})}/>
      <label><input type="checkbox" checked={note.resolved} disabled={busy} onChange={e=>patch(note.id,{resolved:e.target.checked})}/>{t("Resolved")}</label>
      <button type="button" className="btn" disabled={busy} onClick={()=>change(notes.filter(n=>n.id!==note.id))}>{t("Delete")}</button>
    </article>)}</div></div>}
    </Dialog.Popup></Dialog.Portal>
  </Dialog.Root>;
}
