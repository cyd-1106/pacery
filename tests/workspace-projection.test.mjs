import assert from "node:assert/strict";
import test from "node:test";
import { createTagFilter } from "../src/features/tags/catalog.ts";
import { selectionAfterReplay } from "../src/features/tasks/selection.ts";
import { replayedVisibleIds } from "../src/workspace/replayedVisibleIds.ts";
import { projectWorkspace } from "../src/workspace/workspaceProjection.ts";

const today = "2028-02-28";
const tomorrow = "2028-02-29";
const nextDay = "2028-03-01";
const dates = { startDate: null, deadline: null, tonightDate: null };

function task(id, overrides = {}) {
  return {
    ...dates,
    id, title: id, notes: "", status: "pending", endedAt: null, trashedAt: null, checklist: [],
    areaId: null, projectId: null, headingId: null, standalone: false, paused: false,
    ...overrides,
  };
}

function project(id, overrides = {}) {
  return {
    ...dates, id, title: id, notes: "", areaId: null, paused: false, progress: { completed: 0, total: 0 },
    ...overrides,
  };
}

function workspaceContext(view, overrides = {}) {
  return {
    view, today, tomorrow, areaId: null, projectId: null, tagId: null, projects: [],
    activeView: view !== "logbook" && view !== "trash", hasProject: false, projectHeadings: [],
    tasks: [], history: [], projectHistory: [], historyFilter: "all", timeZone: "Asia/Shanghai",
    orderForDay: null, groupToday: false, upcomingCaptureDay: tomorrow, matchesTags: () => true,
    ...overrides,
  };
}

function workspace(view, overrides) {
  return projectWorkspace(workspaceContext(view, overrides));
}

test("Today retains full saved order while selection follows grouped rows and active tags", () => {
  const tasks = [
    task("inbox", { startDate: today }),
    task("member", { startDate: today, projectId: "project" }),
    task("filtered", { startDate: today }),
    task("revealed", { startDate: today, projectId: "project" }),
    task("tonight", { tonightDate: today }),
    task("paused-due", { deadline: today, projectId: "paused" }),
    task("paused-start", { startDate: today, projectId: "paused" }),
  ];
  const catalog = {
    tags: [{ id: "home", name: "Home" }, { id: "next", name: "Next" }],
    memberships: ["inbox", "member", "filtered", "tonight", "paused-due"].flatMap((id) =>
      (id === "filtered" ? ["home"] : ["home", "next"]).map((tagId) => ({ kind: "task", id, tagId }))),
  };
  catalog.memberships.push(...catalog.tags.map(({ id: tagId }) => ({ kind: "project", id: "project", tagId })));
  const filter = createTagFilter(catalog, null, ["home", "deleted", "next"], "revealed");
  const orderForDay = ["task:filtered", "task:revealed", "task:inbox", "project:project", "task:member", "task:tonight", "task:paused-due"];
  const result = workspace("today", {
    tasks, projects: [project("project", { startDate: today }), project("paused", { paused: true })],
    groupToday: true, orderForDay, matchesTags: filter.matchesTags,
  });

  assert.deepEqual(filter.activeTagFilters, ["home", "next"]);
  assert.deepEqual(result.dayRows.map(({ key }) => key), orderForDay);
  assert.deepEqual(result.visibleIds, ["revealed", "member", "inbox", "tonight", "paused-due"]);
  const [daytime, tonight, pausedDue] = result.dayGroups;
  assert.deepEqual([...daytime.groups.get("project")].map(({ key }) => key), ["task:revealed", "project:project", "task:member"]);
  assert.equal(result.todayGroupByTask.get("member"), daytime.groups.get("project"));
  assert.deepEqual([...tonight.groups.keys()], [null]);
  assert.deepEqual([...pausedDue.groups.keys()], ["paused"]);
});

test("Upcoming keeps both date nodes and orders unique tasks by first visible occurrence", () => {
  const result = workspace("upcoming", {
    tasks: [
      task("deadline-only", { deadline: nextDay, projectId: "paused", startDate: tomorrow }),
      task("double", { startDate: tomorrow, deadline: nextDay }),
      task("merged", { startDate: tomorrow, deadline: tomorrow }),
    ],
    projects: [project("paused", { paused: true })],
    upcomingCaptureDay: "2028-03-02",
  });

  assert.deepEqual(result.upcomingDates, [tomorrow, nextDay, "2028-03-02"]);
  assert.deepEqual(result.upcomingGroups.get(tomorrow).map(({ item, start, due }) => [item.id, start, due]),
    [["double", true, false], ["merged", true, true]]);
  assert.deepEqual(result.upcomingGroups.get(nextDay).map(({ item, start, due }) => [item.id, start, due]),
    [["deadline-only", false, true], ["double", false, true]]);
  assert.deepEqual([...result.upcomingTaskDays], [["double", tomorrow], ["merged", tomorrow], ["deadline-only", nextDay]]);
  assert.deepEqual(result.visibleIds, ["double", "merged", "deadline-only"]);
});

test("Deadlines, Project and Logbook each return the order used by task selection", () => {
  const tasks = [
    task("last", { projectId: "p", headingId: "h", deadline: nextDay }),
    task("middle", { projectId: "p", headingId: "deleted-heading", deadline: tomorrow }),
    task("first", { projectId: "other", deadline: today }),
  ];
  assert.deepEqual(workspace("deadlines", { tasks }).visibleIds, ["first", "middle", "last"]);
  assert.deepEqual(workspace("project:p", {
    tasks, projectId: "p", hasProject: true, projectHeadings: [{ id: "h", title: "Heading", projectId: "p" }],
  }).visibleIds, ["middle", "last"]);

  const done = task("done", { status: "completed", endedAt: "2028-02-28T15:59:00Z" });
  const canceled = task("canceled", { status: "canceled", endedAt: "2028-02-28T16:01:00Z" });
  const finishedProject = { id: "p", title: "Project", status: "completed", endedAt: "2028-02-28T16:00:00Z", canReopen: true };
  const result = workspace("logbook", {
    history: [done, canceled], projectHistory: [finishedProject], historyFilter: "completed",
  });
  assert.deepEqual([...result.historyDays], [[tomorrow, [finishedProject]], [today, [done]]]);
  assert.deepEqual(result.visibleIds, ["done"]);
});


test("Undo keeps the current selection when the restored task is hidden by Today tags", () => {
  const tagged = task("tagged", { startDate: today });
  const hidden = task("hidden", { startDate: today });
  const catalog = {
    tags: [{ id: "focused", name: "Focused" }],
    memberships: [{ tagId: "focused", kind: "task", id: tagged.id }],
  };
  const { matchesTags } = createTagFilter(catalog, null, ["focused"], null);
  const context = workspaceContext("today", { matchesTags });
  const after = replayedVisibleIds("today", [tagged, hidden], {
    projects: [], headings: [], archive: null, projectHistory: null,
  }, context);

  const selected = { ids: new Set(["tagged"]), anchor: "tagged", active: "tagged" };
  assert.deepEqual(after, ["tagged"]);
  assert.deepEqual(selectionAfterReplay(selected, ["tagged"], after, ["hidden"], null), selected);
});

test("Replay sees the saved Today order and Upcoming's first occurrence order", () => {
  const snapshot = { projects: [], headings: [], archive: null, projectHistory: null };
  const tasks = [task("first", { startDate: today, deadline: nextDay }), task("second", { deadline: tomorrow })];
  assert.deepEqual(replayedVisibleIds("today", [tasks[0], task("second", { startDate: today })], snapshot,
    workspaceContext("today", { orderForDay: ["task:second", "task:first"] })), ["second", "first"]);
  assert.deepEqual(replayedVisibleIds("upcoming", tasks, snapshot, workspaceContext("upcoming")), ["second", "first"]);
});
