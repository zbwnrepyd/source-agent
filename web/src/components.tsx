import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { safeUrl } from "./model.ts";

export function Indicator({ children, tone }: { children: ReactNode; tone?: string }) {
  return <span className={`indicator${tone ? ` tone-${tone}` : ""}`}>{children}</span>;
}

export function ExternalLink({ href, children }: { href: string | null | undefined; children: ReactNode }) {
  const safeHref = safeUrl(href);
  return safeHref ? <a className="external" href={safeHref} target="_blank" rel="noreferrer">{children} <span aria-hidden="true">↗</span></a> : null;
}

export function QueryStatus({ loading, error, reload }: { loading?: boolean; error?: string; reload?: () => void }) {
  return <>
    {loading && <p className="message" role="status">加载中…</p>}
    {error && <div className="message error" role="alert"><span>{error}</span>{reload && <button type="button" className="text-button" onClick={reload}>重试</button>}</div>}
  </>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Modal({ title, onClose, children, busy }: { title: string; onClose: () => void; children: ReactNode; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={heading} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="modal-header"><h2 id={heading}>{title}</h2><button disabled={busy} className="icon-button" type="button" aria-label="关闭" onClick={onClose}>×</button></div>
    {children}
  </dialog>;
}

export function useOpenDetail() {
  const ref = useRef<HTMLElement>(null);
  return {
    ref,
    reveal() {
      requestAnimationFrame(() => {
        const panel = ref.current;
        if (!panel) return;
        panel.focus({ preventScroll: true });
        if (window.matchMedia("(max-width: 1030px)").matches) panel.scrollIntoView({ block: "start" });
      });
    },
  };
}
