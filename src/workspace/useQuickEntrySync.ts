import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useRef } from "react";
import { t } from "../shared/i18n/locale";
import type { QuickEntryReadStamp } from "./useWorkspaceData";
import type { View } from "./views";
import type { ArchiveView, QuickEntryUpdate } from "./workspaceTypes";

export function useQuickEntrySync({ enabled, view, archiveView, canSync, readStamp, applySnapshot }: {
  enabled: boolean;
  view: View;
  archiveView: ArchiveView | null;
  canSync: () => boolean;
  readStamp: () => QuickEntryReadStamp;
  applySnapshot: (update: QuickEntryUpdate, stamp: QuickEntryReadStamp) => boolean;
}) {
  const revision = useRef(0);
  const reading = useRef(false);

  const applyUpdate = useEffectEvent((update: QuickEntryUpdate, requestedView: View, stamp: QuickEntryReadStamp) => {
    if (requestedView !== view || !canSync()) return;
    if (applySnapshot(update, stamp)) revision.current = update.revision;
  });

  const synchronize = useEffectEvent(async (isActive: () => boolean) => {
    if (reading.current || !canSync()) return;
    const stamp = readStamp();
    reading.current = true;
    try {
      const update = await invoke<QuickEntryUpdate | null>("quick_entry_updates", { since: revision.current, archive: archiveView });
      if (update && isActive()) applyUpdate(update, view, stamp);
    } catch (error) {
      console.error(t("Couldn’t synchronize Quick Entry."), error);
    } finally {
      reading.current = false;
    }
  });

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const refresh = () => { if (active) void synchronize(() => active); };
    const listening = listen<number>("quick-entry-saved", ({ payload }) => {
      if (payload > revision.current) refresh();
    }).catch((error) => console.error(t("Couldn’t listen for Quick Entry saves."), error));
    window.addEventListener("focus", refresh);
    const poll = window.setInterval(() => { if (document.hasFocus()) refresh(); }, 2500);
    refresh();
    return () => {
      active = false;
      window.clearInterval(poll);
      window.removeEventListener("focus", refresh);
      void listening.then((unlisten) => unlisten?.());
    };
  }, [enabled]);
}
