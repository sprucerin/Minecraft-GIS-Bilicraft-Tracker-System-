import {useEffect, useId, useRef, useState, type ReactNode} from "react";
import {CircleHelp} from "lucide-react";

// Native popovers stay above scroll containers and modal dialogs. The browser
// handles light dismissal and Escape, including when a dialog is underneath.
export function Help({label,children}:{label:string;children:ReactNode}) {
  const id=useId();
  const trigger=useRef<HTMLButtonElement>(null);
  const note=useRef<HTMLSpanElement>(null);
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    if(!open)return;
    const element=note.current!;
    function dismiss(){element.hidePopover()}
    window.addEventListener("scroll",dismiss,true);
    window.addEventListener("resize",dismiss);
    return ()=>{
      window.removeEventListener("scroll",dismiss,true);
      window.removeEventListener("resize",dismiss);
    };
  },[open]);

  return <>
    <button className="helpButton" type="button" ref={trigger} popoverTarget={id}
      aria-label={label+"说明"} aria-expanded={open} onClick={e=>e.stopPropagation()}>
      <CircleHelp aria-hidden="true"/>
    </button>
    <span ref={note} id={id} role="note" className="helpNote" popover="auto"
      onClick={e=>{e.preventDefault();e.stopPropagation()}}
      onToggle={e=>{
        const el=e.currentTarget;
        const visible=el.matches(":popover-open");
        setOpen(visible);
        if(!visible)return;
        const button=trigger.current!.getBoundingClientRect();
        const above=button.top-el.offsetHeight-7;
        const below=button.bottom+7;
        el.style.top=(below+el.offsetHeight>innerHeight-10 ? Math.max(10,above) : below)+"px";
        el.style.left=Math.max(10,Math.min(button.left-12,innerWidth-el.offsetWidth-10))+"px";
      }}>{children}</span>
  </>;
}
