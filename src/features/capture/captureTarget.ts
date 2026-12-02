import type { MoveOption } from "../tasks/taskDestinations";
import { t } from "../../shared/i18n/locale";

export type CaptureTarget = MoveOption & { day: string | null };
export type CaptureDraft = { id: string; target: CaptureTarget };
export const inboxCapture: CaptureTarget = { destination: { kind: "inbox" }, day: null, label: t("Inbox") };

export function standaloneCapture(day: string | null): CaptureTarget {
  return { destination: { kind: "standalone" }, day, label: t("Standalone tasks") };
}
