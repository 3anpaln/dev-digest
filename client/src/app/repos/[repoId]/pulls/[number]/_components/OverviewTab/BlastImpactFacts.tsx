import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import styles from "./overview.module.css";

export function ImpactFacts({ kind, facts }: { kind: "endpoints" | "crons"; facts: string[] }) {
  const t = useTranslations("blast");
  if (facts.length === 0) return null;
  const FactIcon = kind === "endpoints" ? Icon.Globe : Icon.Clock;
  return (
    <ul className={styles.facts} aria-label={t(`facts.${kind}`)} data-kind={kind}>
      {facts.map((fact) => (
        <li key={fact}><FactIcon size={14} aria-hidden="true" />{fact}</li>
      ))}
    </ul>
  );
}
