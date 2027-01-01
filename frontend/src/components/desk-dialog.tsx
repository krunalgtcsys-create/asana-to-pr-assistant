"use client";

import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

export function DeskDialog({ title, children, onDismiss, busy = false }: {
  title: string;
  children: ReactNode;
  onDismiss: () => void;
  busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && document.contains(previous)) previous.focus();
    };
  }, []);
  useEffect(() => { heading.current?.focus(); }, [title]);
  return <dialog ref={dialog} className="desk-dialog" aria-labelledby={headingId} onCancel={(event) => { event.preventDefault(); if (!busy) onDismiss(); }}>
    <h2 ref={heading} id={headingId} tabIndex={-1}>{title}</h2>
    {children}
  </dialog>;
}
