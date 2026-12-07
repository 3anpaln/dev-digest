"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import styles from "./project-context.module.css";

export function ContextDialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const t = useTranslations("context");
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    const trigger = document.activeElement;
    node?.showModal();
    return () => {
      node?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby={id} className={styles.dialog} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className={styles.stack}>
        <header className={styles.actions}>
          <h2 className={styles.path} id={id}>{title}</h2>
          <Button size="sm" type="button" icon="X" aria-label={t("close")} onClick={onClose} />
        </header>
        {children}
      </div>
    </dialog>
  );
}
