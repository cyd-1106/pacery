import { cloneElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

const estimatedRowHeight = 46;
const overscan = 12;

function rowAt(offsets: number[], y: number) {
  let first = 0;
  let last = offsets.length - 1;
  while (first < last) {
    const middle = Math.floor((first + last + 1) / 2);
    if (offsets[middle] <= y) first = middle;
    else last = middle - 1;
  }
  return first;
}

export function VirtualTaskList<T extends { id: string }>({ items, pinnedIds, render, ...labels }: {
  items: T[]; pinnedIds: (string | null | undefined)[];
  render: (item: T) => ReactElement;
  "aria-label"?: string; "aria-labelledby"?: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  const measured = useRef(new Map<string, number>());
  const resize = useRef<ResizeObserver | null>(null);
  const [version, setVersion] = useState(0);
  const [windowRange, setWindowRange] = useState({ top: 0, bottom: 680 });
  const indices = useMemo(() => new Map(items.map(({ id }, index) => [id, index])), [items]);
  const offsets = useMemo(() => {
    const heights = measured.current;
    const offsets = [0];
    for (const item of items) offsets.push(offsets[offsets.length - 1] + (heights.get(item.id) ?? estimatedRowHeight));
    return offsets;
  }, [items, version]);

  useLayoutEffect(() => {
    const pane = list.current?.closest<HTMLElement>(".page");
    if (!pane) return;
    let frame = 0;
    function update() {
      frame = 0;
      if (!pane || !list.current) return;
      const top = pane.getBoundingClientRect().top - list.current.getBoundingClientRect().top;
      const bottom = top + pane.clientHeight;
      setWindowRange((previous) => previous.top === top && previous.bottom === bottom ? previous : { top, bottom });
    }
    function queueUpdate() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.virtualId;
        if (!id) continue;
        const height = entry.borderBoxSize[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
        if (height && measured.current.get(id) !== height) {
          measured.current.set(id, height);
          changed = true;
        }
      }
      if (changed) setVersion((current) => current + 1);
      queueUpdate();
    });
    resize.current = observer;
    observer.observe(pane);
    pane.addEventListener("scroll", queueUpdate, { passive: true });
    update();
    return () => {
      cancelAnimationFrame(frame);
      resize.current = null;
      observer.disconnect();
      pane.removeEventListener("scroll", queueUpdate);
    };
  }, []);

  useLayoutEffect(() => {
    const observer = resize.current;
    const rows = list.current?.querySelectorAll("[data-virtual-id]");
    rows?.forEach((row) => observer?.observe(row));
    return () => rows?.forEach((row) => observer?.unobserve(row));
  });

  const first = Math.max(0, rowAt(offsets, windowRange.top) - overscan);
  const end = Math.min(items.length, rowAt(offsets, windowRange.bottom) + overscan + 1);
  const indicesToShow = new Set<number>();
  for (let index = first; index < end; index++) indicesToShow.add(index);
  for (const id of pinnedIds) {
    const index = id ? indices.get(id) : undefined;
    if (index !== undefined) indicesToShow.add(index);
  }

  const rows: ReactElement[] = [];
  function addGap(start: number, end: number) {
    if (end > start) rows.push(<li className="virtual-task-gap" key={`gap-${start}`} aria-hidden="true"
      style={{ height: offsets[end] - offsets[start] }} />);
  }
  let next = 0;
  for (const index of Array.from(indicesToShow).sort((a, b) => a - b)) {
    addGap(next, index);
    const item = items[index];
    rows.push(cloneElement(render(item) as ReactElement<{ "data-virtual-id": string; "aria-posinset": number; "aria-setsize": number }>, {
      key: item.id,
      "data-virtual-id": item.id,
      "aria-posinset": index + 1,
      "aria-setsize": items.length,
    }));
    next = index + 1;
  }
  addGap(next, items.length);

  return <ul {...labels} className="task-list" ref={list}>{rows}</ul>;
}
