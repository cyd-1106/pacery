import type { ReactNode } from "react";

export function ActionDisclosure({ label, name, children }: { label: string; name?: string; children: ReactNode }) {
  return <details className="action-disclosure" onKeyDown={(event) => {
    const disclosure = event.currentTarget;
    if (event.key === "Escape" && disclosure.open) {
      event.preventDefault();
      disclosure.open = false;
      disclosure.querySelector("summary")?.focus();
    }
  }}>
    <summary className="secondary" aria-label={name}>{label}</summary>
    <div className="disclosed-actions">{children}</div>
  </details>;
}

export function closeActionDisclosure(trigger: HTMLElement) {
  const disclosure = trigger.closest<HTMLDetailsElement>(".action-disclosure");
  const summary = disclosure?.querySelector("summary");
  if (!disclosure || !summary) return trigger;
  disclosure.open = false;
  summary.focus();
  return summary;
}
