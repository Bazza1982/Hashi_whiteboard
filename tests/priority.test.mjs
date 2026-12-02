import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.mjs";
import {
  PRIORITIES,
  PRIORITY_KEYS,
  PRIORITY_RANK,
  coercePriority,
  readPriority,
  priorityRank,
} from "../shared/contract.mjs";

// The priority field exists so urgency stops living in title text. These tests
// hold the four promises the board depends on: it is writable and clearable,
// it is refused rather than silently dropped when it is wrong, it is readable
// on every board surface, and a card that never set one still works.

const create = async (f, key, extra = {}) =>
  f.call("/api/cards", { method: "POST", body: await f.work(key, extra) });

test("a priority is written, read back on every surface and cleared", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  assert.deepEqual(PRIORITY_KEYS, ["p0", "p1", "p2", "p3"]);

  const created = await create(f, "priority/p0", {
    title: "P0 card",
    priority: "p0",
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const card = created.body.card;
  assert.equal(card.priority, "p0");

  // Card detail, the directory page and the board snapshot are three different
  // projections; a field that only appears in one of them is a bug a reader
  // finds before a test does.
  assert.equal(
    (await f.call(`/api/cards/${card.id}`)).body.card.priority,
    "p0",
  );
  const listed = (
    await f.call("/api/cards?project=acceptance")
  ).body.cards.find((c) => c.id === card.id);
  assert.equal(listed.priority, "p0");
  const onBoard = (await f.call("/api/board")).body.cards.find(
    (c) => c.id === card.id,
  );
  assert.equal(onBoard.priority, "p0");

  // Upper case is the same choice, stored the canonical way.
  const shouted = await f.call(`/api/cards/${card.id}`, {
    method: "PATCH",
    body: { expected_revision: card.revision, changes: { priority: "P2" } },
  });
  assert.equal(shouted.status, 200, JSON.stringify(shouted.body));
  assert.equal(shouted.body.card.priority, "p2");

  // Empty is the documented way to clear it, and it really clears it.
  const cleared = await f.call(`/api/cards/${card.id}`, {
    method: "PATCH",
    body: {
      expected_revision: shouted.body.card.revision,
      changes: { priority: "" },
    },
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.card.priority, "");
});

test("a card that never set a priority reads as unset instead of failing", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  // A client that predates the field simply does not send it.
  const plain = await create(f, "priority/plain", { title: "No priority" });
  assert.equal(plain.status, 200);
  assert.equal(plain.body.card.priority, "");

  // And a document stored before the field existed must stay readable: this is
  // the migration the field is not allowed to need.
  const stored = f.store.get(plain.body.card.id);
  delete stored.priority;
  f.store.save("card", stored);
  const read = await f.call(`/api/cards/${plain.body.card.id}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.card.priority, "");
  // An unreadable stored value is treated as unset rather than making the whole
  // card unreadable, the same tolerance work nature has.
  assert.equal(readPriority("urgent"), "");
  assert.equal(readPriority(null), "");
  assert.equal(readPriority("P1"), "p1");
});

test("a bad priority is refused whole and never reaches the card", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const bad = await create(f, "priority/bad", { priority: "urgent" });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  assert.equal(bad.body.error.code, "invalid_priority");
  assert.deepEqual(bad.body.error.allowed, PRIORITY_KEYS);

  const card = (await create(f, "priority/keep", { priority: "p1" })).body.card;
  const rejected = await f.call(`/api/cards/${card.id}`, {
    method: "PATCH",
    body: {
      expected_revision: card.revision,
      changes: { priority: "P5", title: "should not land" },
    },
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error.code, "invalid_priority");
  // A refused edit changes nothing at all — not the priority, not the title
  // that travelled with it.
  const after = (await f.call(`/api/cards/${card.id}`)).body.card;
  assert.equal(after.priority, "p1");
  assert.equal(after.title, card.title);

  assert.throws(() => coercePriority(3), /must be a string/);
  assert.equal(coercePriority("  P0 "), "p0");
  assert.equal(coercePriority(""), "");
});

test("the directory filters by priority and the filter refuses a typo", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const urgent = (await create(f, "priority/urgent", { priority: "p0" })).body
    .card;
  const queued = (await create(f, "priority/queued", { priority: "p2" })).body
    .card;
  const plain = (await create(f, "priority/none")).body.card;

  const p0 = (await f.call("/api/cards?priority=p0")).body;
  assert.deepEqual(
    p0.cards.map((c) => c.id),
    [urgent.id],
  );
  assert.equal(p0.total, 1);
  const p2 = (await f.call("/api/cards?priority=p2")).body;
  assert.deepEqual(
    p2.cards.map((c) => c.id),
    [queued.id],
  );
  // No filter still returns everything, unset cards included. The fixture's
  // topic card is filtered out by kind so this counts only the work cards.
  const all = (await f.call("/api/cards?kind=work")).body;
  assert.deepEqual(
    new Set(all.cards.map((c) => c.id)),
    new Set([urgent.id, queued.id, plain.id]),
  );
  // A filter the board cannot answer is refused, so a typo cannot read as
  // "nothing is urgent".
  const typo = await f.call("/api/cards?priority=P0!");
  assert.equal(typo.status, 400);
  assert.equal(typo.body.error.code, "invalid_priority");
});

test("one order for every reader: P0, P1, P2, P3, unset", () => {
  assert.deepEqual(PRIORITY_RANK, { p0: 0, p1: 1, p2: 2, p3: 3 });
  const sorted = ["", "p3", "p0", "p2", "p1", "urgent"]
    .map((value) => ({ value, rank: priorityRank(value) }))
    .sort((a, b) => a.rank - b.rank)
    .map((item) => item.value);
  // An unreadable value sorts with the unset cards instead of leading the list.
  assert.deepEqual(sorted, ["p0", "p1", "p2", "p3", "", "urgent"]);
  assert.equal(PRIORITIES.length, 4);
  assert.deepEqual(
    PRIORITIES.map((p) => p.label),
    ["P0", "P1", "P2", "P3"],
  );
});

// Arranging a topic reads the same order the sidebar does. Before this, tidy
// sorted purely by state, so a P3 already running was placed above a P0 that
// had not started — the canvas contradicted the list right beside it.
test("arranging a topic puts priority above state and keeps state as the tie-break", async (t) => {
  const f = await fixture({ accessMode: "lan" });
  t.after(() => f.close());
  const make = async (key, extra) =>
    (
      await f.call("/api/cards", {
        method: "POST",
        body: await f.work(key, { project: "acceptance", ...extra }),
      })
    ).body.card;
  const urgent = await make("priority/tidy-urgent", {
    title: "Urgent not started",
    priority: "p0",
    status: "planned",
  });
  const runningLow = await make("priority/tidy-running-low", {
    title: "Lower priority already running",
    priority: "p3",
    status: "in_progress",
  });
  // Equal priority: the state order the arrangement always had is kept.
  const samePlanned = await make("priority/tidy-same-planned", {
    title: "Same priority planned",
    priority: "p1",
    status: "planned",
  });
  const sameRunning = await make("priority/tidy-same-running", {
    title: "Same priority running",
    priority: "p1",
    status: "in_progress",
  });
  const snapshot = (await f.call("/api/board")).body;
  const measurements = snapshot.cards.map((c) => ({
    id: c.id,
    width: 292,
    height: c.kind === "topic" ? 220 : 520,
  }));
  const response = await f.call("/api/layout/tidy", {
    method: "POST",
    body: { expected_revision: snapshot.revision, measurements },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const after = (await f.call("/api/board")).body;
  const at = (id) => after.cards.find((c) => c.id === id).position;
  assert.ok(
    at(urgent.id).y < at(runningLow.id).y,
    "a planned P0 sits above a running P3",
  );
  assert.ok(
    at(sameRunning.id).y < at(samePlanned.id).y,
    "equal priority still orders by state",
  );
});

// The canvas planner lays a dependency column out twice: the first pass is the
// priority order, the second aligns each card with its neighbours. That second
// pass used to win, so a P3 whose prerequisite happened to sit first landed
// above a P0 whose prerequisite sat second — the canvas contradicted the list
// again, one layer deeper than the first fix.
test("a dependency column keeps priority above neighbour alignment", async (t) => {
  const f = await fixture({ accessMode: "lan" });
  t.after(() => f.close());
  const make = async (key, extra) =>
    (
      await f.call("/api/cards", {
        method: "POST",
        body: await f.work(key, { project: "acceptance", ...extra }),
      })
    ).body.card;
  const depend = async (source, target) => {
    const r = await f.call("/api/edges", {
      method: "POST",
      body: {
        source: source.id,
        target: target.id,
        relation: "depends_on",
        label: "needs",
      },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  // First column, in the order the first sort produces: P0 then P3.
  const anchorUrgent = await make("priority/col-anchor-urgent", {
    title: "Anchor urgent",
    priority: "p0",
    status: "planned",
  });
  const anchorLow = await make("priority/col-anchor-low", {
    title: "Anchor low",
    priority: "p3",
    status: "planned",
  });
  // Second column: the P3 hangs off the prerequisite that sits first and the P0
  // off the one that sits second, which is exactly what used to flip them.
  const lowLater = await make("priority/col-later-low", {
    title: "Later low",
    priority: "p3",
    status: "planned",
  });
  const urgentLater = await make("priority/col-later-urgent", {
    title: "Later urgent",
    priority: "p0",
    status: "planned",
  });
  // depends_on reads "source depends on target", so the prerequisite is target.
  await depend(lowLater, anchorUrgent);
  await depend(urgentLater, anchorLow);

  const snapshot = (await f.call("/api/board")).body;
  const measurements = snapshot.cards.map((c) => ({
    id: c.id,
    width: 292,
    height: c.kind === "topic" ? 220 : 520,
  }));
  const response = await f.call("/api/layout/tidy", {
    method: "POST",
    body: { expected_revision: snapshot.revision, measurements },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const after = (await f.call("/api/board")).body;
  const at = (id) => after.cards.find((c) => c.id === id).position;

  assert.ok(
    at(urgentLater.id).y < at(lowLater.id).y,
    "a P0 sits above a P3 in the same dependency column",
  );
  // Dependency columns themselves are untouched: both later cards sit to the
  // right of their prerequisites, and next to each other.
  assert.equal(at(urgentLater.id).x, at(lowLater.id).x);
  assert.ok(at(lowLater.id).x > at(anchorUrgent.id).x);
  assert.ok(at(urgentLater.id).x > at(anchorLow.id).x);
});
