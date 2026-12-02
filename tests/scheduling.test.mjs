import assert from "node:assert/strict";
import { test } from "node:test";
import { dayOffset, localDay, nextMonday } from "../src/features/scheduling/calendar.ts";
import { applyDayOrder, historyByDay, isAnytime, startsTomorrow, stepSelection, todaySection, upcomingNodes } from "../src/features/scheduling/dateViews.ts";

test("calendar shortcuts preserve local days at month, leap and week boundaries", () => {
  assert.equal(dayOffset("2028-02-29", 1), "2028-03-01");
  assert.equal(dayOffset("2028-12-31", 1), "2029-01-01");
  assert.equal(nextMonday("2028-02-28"), "2028-03-06");
  assert.equal(nextMonday("2028-02-27"), "2028-02-28");
});

test("Tonight expires at midnight and Today is recomputed in a different time zone", () => {
  const instant = new Date("2028-02-28T16:30:00Z");
  assert.equal(localDay(instant, "Asia/Shanghai"), "2028-02-29");
  assert.equal(localDay(instant, "America/Los_Angeles"), "2028-02-28");
  const task = { startDate: "2028-02-29", deadline: "2028-03-01", tonightDate: "2028-02-29" };
  assert.equal(todaySection(task, localDay(instant, "Asia/Shanghai"), false), "tonight");
  assert.equal(todaySection(task, localDay(instant, "America/Los_Angeles"), false), null);
  assert.equal(todaySection(task, "2028-03-01", false), "daytime");
  assert.equal(todaySection(task, "2028-03-01", true), "pausedDue");
  assert.equal(todaySection({...task, startDate: null, tonightDate: null}, "2028-03-01", false), "daytime");
  assert.deepEqual(task, { startDate: "2028-02-29", deadline: "2028-03-01", tonightDate: "2028-02-29" });
});

test("Logbook honors status and recomputes local days from the same UTC timestamps", () => {
  const entries = [
    { id: "done", endedAt: "2028-02-28T16:30:00Z", status: "completed" },
    { id: "canceled", endedAt: "2028-02-28T16:30:00Z", status: "canceled" },
  ];
  assert.deepEqual([...historyByDay(entries, "completed", "Asia/Shanghai")], [["2028-02-29", [entries[0]]]]);
  assert.deepEqual([...historyByDay(entries, "all", "America/Los_Angeles")], [["2028-02-28", entries]]);
});

test("a selected batch moves one position while preserving selected order", () => {
  const rows = ["task:a", "task:b", "project:c", "task:d"].map((key) => ({ key }));
  const batch = new Set(["task:b", "task:d"]);
  assert.deepEqual(stepSelection(rows, batch, "up").map(({ key }) => key), ["task:b", "task:a", "task:d", "project:c"]);
  assert.deepEqual(applyDayOrder(rows, ["task:d", "task:b"]).map(({ key }) => key), ["task:d", "task:b", "task:a", "project:c"]);
});

test("Upcoming groups matching dates, splits separate dates, and preserves paused deadlines", () => {
  const dates = { startDate: "2028-02-29", deadline: "2028-03-02", tonightDate: null };
  assert.deepEqual(upcomingNodes(dates, "2028-02-28", false), [
    { day: "2028-02-29", start: true, due: false },
    { day: "2028-03-02", start: false, due: true },
  ]);
  assert.deepEqual(upcomingNodes({...dates, deadline: dates.startDate}, "2028-02-28", false),
    [{ day: "2028-02-29", start: true, due: true }]);
  assert.deepEqual(upcomingNodes(dates, "2028-02-28", true),
    [{ day: "2028-03-02", start: false, due: true }]);
  assert.deepEqual(upcomingNodes(dates, "2028-02-29", false),
    [{ day: "2028-03-02", start: false, due: true }]);
  assert.equal(dates.startDate, "2028-02-29");
});

test("Anytime and Tomorrow use availability and start dates independently of a future deadline", () => {
  const dates = { startDate: null, deadline: "2028-03-02", tonightDate: null };
  assert.equal(isAnytime(dates, "2028-02-28", false), true);
  assert.equal(isAnytime(dates, "2028-02-28", false, false), false);
  assert.equal(isAnytime(dates, "2028-02-28", true), false);
  assert.equal(isAnytime({ ...dates, startDate: "2028-02-29" }, "2028-02-28", false), false);
  assert.equal(startsTomorrow({ ...dates, startDate: "2028-02-29" }, "2028-02-29", false), true);
  assert.equal(startsTomorrow({ ...dates, startDate: "2028-02-29" }, "2028-02-29", true), false);
  assert.equal(startsTomorrow(dates, "2028-03-02", false), false);
});
