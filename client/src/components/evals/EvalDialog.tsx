"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "@devdigest/ui";
import { useEvalWorkspace } from "@/lib/hooks/evals";
import styles from "./evals.module.css";

export function EvalWorkspaceGate({ children }: { children: ReactNode }) {
  const scope = useEvalWorkspace();
  if (scope.isError) return <EvalError message={scope.error.message}>
    <Button type="button" onClick={() => void scope.refetch()}>Retry workspace</Button>
  </EvalError>;
  if (scope.isPending) return <p role="status">Loading workspace…</p>;
  return <>{children}</>;
}

export function EvalError({ message, children }: { message: string; children?: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const alert = ref.current;
    if (alert?.closest("dialog[open]")) alert.focus();
  }, [message]);
  return <p ref={ref} role="alert" tabIndex={-1}>{message}{children && <>{" "}{children}</>}</p>;
}

export function EvalDialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    if (typeof dialog?.showModal === "function") dialog.showModal();
    else dialog?.setAttribute("open", "");
    return () => {
      if (typeof dialog?.close === "function") dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  return <dialog ref={ref} className={styles.dialog} aria-labelledby={label} onCancel={(event) => {
    event.preventDefault();
    onClose();
  }}>
    <header className={styles.dialogHeader}>
      <h2 id={label}>{title}</h2>
      <Button size="sm" type="button" icon="X" aria-label="Close" onClick={onClose} />
    </header>
    <div className={styles.dialogBody}>{children}</div>
  </dialog>;
}
