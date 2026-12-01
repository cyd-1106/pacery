import { localizeMessage, t } from "./locale";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type SearchHit = {
  id: string;
  kind: string;
  title: string;
  path?: string;
  destination: string;
  focusId?: string;
  summary?: string;
  rank: number;
};

const keyOf = (hit: SearchHit) => `${hit.kind}-${hit.id}`;
const viewPath = { inbox: "Inbox", anytime: "Anytime", someday: "Someday", upcoming: "Upcoming" } as const;

function resultPath(hit: SearchHit) {
  if (hit.destination === "logbook" && hit.path?.startsWith("Logbook")) {
    return t("Logbook") + hit.path.slice("Logbook".length);
  }
  for (const [destination, label] of Object.entries(viewPath)) {
    if (hit.destination === destination && hit.path === label) return t(label);
  }
  return hit.path;
}

function resultSummary(summary: string) {
  const separator = summary.indexOf(" · ");
  return separator < 0 ? summary : localizeMessage(summary.slice(0, separator)) + summary.slice(separator);
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

export function QuickFind({ views, recentViews, today, onOpen, onCancel }: {
  views: readonly { id: string; title: string }[];
  recentViews: string[];
  today: string;
  onOpen: (hit: SearchHit) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState(0);
  const [response, setResponse] = useState<{ query: string; all: boolean; hits?: SearchHit[] } | null>(null);
  const [retry, setRetry] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const compositionEnded = useRef(-Infinity);
  const needle = normalize(query.trim());
  const available = response?.query === query && response.all === all;
  const loading = !!needle && !available;
  const failed = !!needle && available && !response.hits;
  const viewsById = new Map(views.map((view) => [view.id, view]));
  const viewHits = (needle ? views : [...new Set([...recentViews, "inbox", "today", "upcoming", "anytime", "someday", "logbook"])]
    .flatMap((id) => viewsById.get(id) ?? [])).flatMap(({ id, title }): SearchHit[] => {
      const name = normalize(title);
      return name.includes(needle)
        ? [{ kind: "View", id, title, destination: id, rank: name === needle ? 0 : name.startsWith(needle) ? 1 : 2 }]
        : [];
    });
  const hits = [...viewHits, ...(needle && available ? response.hits ?? [] : [])]
    .sort((a, b) => a.rank - b.rank).slice(0, 40);
  const current = hits[selected];

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    input.current?.focus();
  }, []);

  useEffect(() => {
    if (!query.trim()) return;
    let active = true;
    void invoke<SearchHit[]>("quick_find", { query, all, today }).then((hits) => {
      if (active) setResponse({ query, all, hits });
    }).catch(() => {
      if (active) setResponse({ query, all });
    });
    return () => { active = false; };
  }, [query, all, today, retry]);

  function choose(hit: SearchHit) {
    dialog.current?.close();
    onOpen(hit);
  }

  function cancel() {
    if (composing.current || performance.now() - compositionEnded.current < 35) return;
    dialog.current?.close();
    onCancel();
  }

  return <dialog ref={dialog} className="quick-find" aria-labelledby="quick-find-title" onCancel={(event) => {
    event.preventDefault();
    cancel();
  }}>
    <h2 id="quick-find-title">{t("Quick Find")}</h2>
    <label className="sr-only" htmlFor="find-query">{t("Search Pacery")}</label>
    <input id="find-query" ref={input} role="combobox" aria-autocomplete="list" aria-controls="find-results"
      aria-expanded={true} aria-activedescendant={current ? `find-${keyOf(current)}` : undefined}
      value={query} placeholder={t("Search Pacery")} autoComplete="off" onChange={(event) => {
        setResponse(null);
        setQuery(event.target.value);
        setSelected(0);
      }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; compositionEnded.current = performance.now(); }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current
          || performance.now() - compositionEnded.current < 35) return;
        if (event.key === "Enter" && current) {
          event.preventDefault();
          choose(current);
        } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && hits.length) {
          event.preventDefault();
          const change = event.key === "ArrowDown" ? 1 : -1;
          const next = Math.max(0, Math.min(hits.length - 1, selected + change));
          setSelected(next);
          document.getElementById(`find-${keyOf(hits[next])}`)?.scrollIntoView({ block: "nearest" });
        }
      }} />
    <label className="find-scope"><input type="checkbox" checked={all} onChange={(event) => {
      setResponse(null);
      setAll(event.target.checked);
      setSelected(0);
      input.current?.focus();
    }} /> {t("Include Notes, Checklist, and Logbook")}</label>
    <ul className="view-results" id="find-results" role="listbox" aria-label={t("Search results")} aria-busy={loading}>
      {hits.map((hit) => <li key={keyOf(hit)} role="presentation">
        <button id={`find-${keyOf(hit)}`} type="button" role="option" aria-selected={hit === current} tabIndex={-1}
          onClick={() => choose(hit)}>
          <strong>{hit.title}</strong><span>{hit.path ? `${localizeMessage(hit.kind)} · ${resultPath(hit)}` : localizeMessage(hit.kind)}</span>
          {hit.summary && <span>{resultSummary(hit.summary)}</span>}
        </button>
      </li>)}
    </ul>
    {loading && <p role="status">{t("Searching…")}</p>}
    {!loading && !failed && !hits.length && <p role="status">{t("No matching results.")}</p>}
    {failed && <p role="alert">{t("Search couldn’t finish.")} <button className="secondary" type="button" onClick={() => {
      setResponse(null);
      setRetry((count) => count + 1);
      input.current?.focus();
    }}>{t("Try again")}</button></p>}
    <button className="secondary" type="button" onClick={cancel}>{t("Cancel")}</button>
  </dialog>;
}
