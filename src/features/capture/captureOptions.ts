import type { DateField } from "../scheduling/schedule";

export type CaptureOptions = Record<DateField, string | null> & { projectId: string | null };
export const defaultCaptureOptions: CaptureOptions = { projectId: null, startDate: null, deadline: null };

export function capturePlacement({ projectId, startDate, deadline }: CaptureOptions) {
  return { projectId, dates: { startDate, deadline, tonightDate: null } };
}
