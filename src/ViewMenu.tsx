import { useEffect, useRef, useState } from "react";

export function ViewMenu<Id extends string>({ choices, onOpen, onCancel }: {
  choices: readonly { id: Id; title: string }[];
  onOpen: (id: Id) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const matches = choices.filter(({ title }) => title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const current = matches[selected];

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    input.current?.focus();
  }, []);

  function choose(id: Id) {
    dialog.current?.close();
    onOpen(id);
  }

  function cancel() {
    dialog.current?.close();
    onCancel();
  }

  return <dialog ref={dialog} aria-labelledby="view-menu-title" onCancel={(event) => {
    event.preventDefault();
    cancel();
  }}>
    <h2 id="view-menu-title">Go to view</h2>
    <label className="sr-only" htmlFor="view-query">Search views</label>
    <input id="view-query" ref={input} role="combobox" aria-autocomplete="list" aria-controls="view-results"
      aria-expanded={true} aria-activedescendant={current ? `view-option-${current.id}` : undefined}
      value={query} placeholder="Search views" autoComplete="off" onChange={(event) => {
        setQuery(event.target.value);
        setSelected(0);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !current) return;
        if (event.key === "Enter") {
          event.preventDefault();
          choose(current.id);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const change = event.key === "ArrowDown" ? 1 : -1;
          setSelected((index) => Math.max(0, Math.min(matches.length - 1, index + change)));
        }
      }} />
    <ul className="view-results" id="view-results" role="listbox" aria-label="Views">
      {matches.map(({ id, title }) => <li key={id} role="presentation">
        <button id={`view-option-${id}`} type="button" role="option" aria-selected={id === current?.id} tabIndex={-1}
          onClick={() => choose(id)}>{title}</button>
      </li>)}
    </ul>
    {!matches.length && <p role="status">No matching views.</p>}
    <button className="secondary" type="button" onClick={cancel}>Cancel</button>
  </dialog>;
}
