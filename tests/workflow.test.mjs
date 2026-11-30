import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixture, work, ADMIN } from "./helpers.mjs";

const patch = async (f, id, token, changes, key = randomUUID()) => {
  const read = await f.call(`/api/cards/${id}`, { token });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  return f.call(`/api/cards/${id}`, {
    token,
    method: "PATCH",
    key,
    body: { expected_revision: read.body.card.revision, changes },
  });
};

const createWork = async (f, key, extra = {}, token = ADMIN) =>
  f.call("/api/cards", {
    token,
    method: "POST",
    body: await f.work(key, extra),
  });

test("the workflow is data: stages can be added and relabelled without touching old cards", async (t) => {
  const f = await fixture();
  t.after(() => f.close());

  const initial = await f.call("/api/workflow");
  assert.equal(initial.status, 200);
  const keys = initial.body.workflow.stages.map((s) => s.key);
  for (const key of [
    "initiated",
    "claimed",
    "working",
    "in_review",
    "changes_requested",
    "testing",
    "approved",
    "merged",
    "deployed",
    "completed",
    "archived",
    "blocked",
  ])
    assert.ok(keys.includes(key), `default workflow is missing ${key}`);
  assert.equal(initial.body.workflow.max_rounds, 5);
  assert.equal(initial.body.workflow.scope, "global");

  // Add a custom stage and let "working" reach it, plus relabel "in_review".
  const stages = initial.body.workflow.stages.map((stage) =>
    stage.key === "working"
      ? { ...stage, allowed_next: [...stage.allowed_next, "signed_off"] }
      : stage.key === "in_review"
        ? { ...stage, label: "等评审中" }
        : stage,
  );
  stages.push({
    key: "signed_off",
    label: "已验收签字",
    label_en: "Signed off",
    category: "terminal",
    status: "done",
    allowed_next: [],
    human_gate: false,
    counts_round: false,
  });
  const updated = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: initial.body.workflow.version, stages },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.version, initial.body.workflow.version + 1);

  const after = await f.call("/api/workflow");
  const index = new Map(after.body.workflow.stages.map((s) => [s.key, s]));
  assert.equal(index.get("signed_off").label, "已验收签字");
  assert.equal(index.get("in_review").label, "等评审中");

  // A card can now use the new stage, and the label is resolved on read.
  const created = await createWork(f, "workflow/custom-stage", {
    body: "result recorded",
  });
  const card = created.body.card;
  assert.equal(card.stage, "initiated");
  assert.equal(card.round, 1);
  assert.equal(card.max_rounds, 5);
  for (const stage of ["claimed", "working", "signed_off"]) {
    const moved = await patch(f, card.id, ADMIN, { stage });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.card.stage, stage);
  }
  const read = await f.call(`/api/cards/${card.id}`);
  assert.equal(read.body.card.stage_label, "已验收签字");
  assert.equal(read.body.card.stage_category, "terminal");
  assert.equal(read.body.card.status, "done");
});

test("cards created before the feature stay readable and are only written when moved", async (t) => {
  const f = await fixture();
  t.after(() => f.close());

  // Simulate a legacy row: no stage, no round, coarse status only.
  const legacy = {
    kind: "work",
    work_key: "workflow/legacy-card",
    title: "旧卡",
    body: "old body",
    project: "acceptance",
    status: "in_progress",
    next_step: "",
    blocker: "",
    repository: "",
    branch: "",
    instance: "",
    pr_url: "",
    merge_status: "not_opened",
    asset_id: "",
    announcement: false,
    id: randomUUID(),
    owner_id: "human-owner",
    created_by: "human-owner",
    revision: 1,
    layout_revision: 1,
    position: { x: 0, y: 0 },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    updated_by: "human-owner",
    archived_at: null,
  };
  f.store.save("card", legacy);

  const read = await f.call(`/api/cards/${legacy.id}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.card.stage, "working");
  assert.equal(read.body.card.stage_label, "进行中");
  assert.equal(read.body.card.round, 1);

  // A plain content edit must not invent workflow fields on the stored card.
  const edited = await patch(f, legacy.id, ADMIN, { title: "旧卡改名" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const stored = f.store.get(legacy.id);
  assert.equal(stored.stage, undefined);
  assert.equal(stored.round, undefined);
  assert.equal(stored.title, "旧卡改名");

  // Moving it once persists an explicit stage and round.
  const moved = await patch(f, legacy.id, ADMIN, { stage: "in_review" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const afterMove = f.store.get(legacy.id);
  assert.equal(afterMove.stage, "in_review");
  assert.equal(afterMove.round, 1);
});

test("only allowed transitions pass and the rejection names the allowed next stages", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/transitions");
  const id = created.body.card.id;

  const illegal = await patch(f, id, ADMIN, { stage: "merged" });
  assert.equal(illegal.status, 409);
  assert.equal(illegal.body.error.code, "invalid_transition");
  assert.deepEqual(illegal.body.error.allowed_next, [
    "claimed",
    "working",
    "blocked",
    "archived",
  ]);

  const unknown = await patch(f, id, ADMIN, { stage: "not_a_stage" });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error.code, "unknown_stage");
  assert.ok(unknown.body.error.stages.includes("initiated"));

  for (const stage of ["claimed", "working", "in_review"])
    assert.equal(
      (await patch(f, id, ADMIN, { stage })).status,
      200,
      `moving to ${stage} should succeed`,
    );
  const read = await f.call(`/api/cards/${id}`);
  assert.equal(read.body.card.stage, "in_review");
  assert.equal(read.body.card.round, 1);
});

test("rework spends rounds and fuses into the halted stage once the budget runs out", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/round-fuse", {
    body: "done enough",
    max_rounds: 2,
  });
  const id = created.body.card.id;
  assert.equal(created.body.card.max_rounds, 2);

  for (const stage of ["claimed", "working", "in_review"])
    assert.equal((await patch(f, id, ADMIN, { stage })).status, 200);

  const rework = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(rework.status, 200, JSON.stringify(rework.body));
  assert.equal(rework.body.card.stage, "changes_requested");
  assert.equal(rework.body.card.round, 2);
  // One round-trip is spent, so one of the two is still available. Reporting
  // `max_rounds - round` here would claim the budget was already gone.
  assert.equal(rework.body.card.rounds_remaining, 1);

  assert.equal((await patch(f, id, ADMIN, { stage: "in_review" })).status, 200);

  // A budget of two buys two complete round-trips, so the second return still
  // travels; only the third is refused.
  const second = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.card.stage, "changes_requested");
  assert.equal(second.body.card.round, 3);
  assert.equal(second.body.card.rounds_remaining, 0);
  assert.equal(second.body.transition.fused, undefined);

  assert.equal((await patch(f, id, ADMIN, { stage: "in_review" })).status, 200);

  const fused = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(fused.status, 200, JSON.stringify(fused.body));
  assert.equal(fused.body.card.stage, "blocked");
  assert.equal(fused.body.card.status, "blocked");
  assert.equal(fused.body.card.round, 4);
  assert.match(fused.body.card.blocker, /max_rounds 2/);
  assert.equal(fused.body.transition.fused, true);
  assert.match(fused.body.transition.reason, /exceeded max_rounds 2/);

  const events = await f.call(`/api/workflow/events?card_id=${id}`);
  const last = events.body.events.at(-1);
  assert.equal(last.from_stage, "in_review");
  assert.equal(last.to_stage, "blocked");
  assert.equal(last.requested_stage, "changes_requested");
  assert.equal(last.fused, true);
});

test("max_rounds resolves card over project over global", async (t) => {
  const f = await fixture();
  t.after(() => f.close());

  const global = (await f.call("/api/workflow")).body.workflow;
  assert.equal(global.max_rounds, 5);

  const scoped = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: global.version,
      project: "acceptance",
      max_rounds: 1,
    },
  });
  assert.equal(scoped.status, 200, JSON.stringify(scoped.body));

  const acceptance = await f.call("/api/workflow?project=acceptance");
  assert.equal(acceptance.body.workflow.scope, "project");
  assert.equal(acceptance.body.workflow.max_rounds, 1);
  assert.equal((await f.call("/api/workflow")).body.workflow.max_rounds, 5);

  const projectCard = await createWork(f, "workflow/rounds-project");
  assert.equal(projectCard.body.card.max_rounds, 1);

  const own = await createWork(f, "workflow/rounds-card", { max_rounds: 7 });
  assert.equal(own.body.card.max_rounds, 7);
  for (const stage of ["claimed", "working", "in_review"]) {
    const moved = await patch(f, own.body.card.id, ADMIN, { stage });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.card.max_rounds, 7);
  }

  // A project budget of 1 buys exactly one complete round-trip: the first
  // return travels, the second one is fused.
  const id = projectCard.body.card.id;
  for (const stage of ["claimed", "working", "in_review"])
    assert.equal((await patch(f, id, ADMIN, { stage })).status, 200);
  const first = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(first.body.card.stage, "changes_requested");
  assert.equal(first.body.card.rounds_remaining, 0);
  assert.equal((await patch(f, id, ADMIN, { stage: "in_review" })).status, 200);
  const fused = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(fused.body.card.stage, "blocked");
  assert.match(fused.body.card.blocker, /max_rounds 1/);

  const cleared = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: (await f.call("/api/workflow")).body.workflow.version,
      project: "acceptance",
      reset: true,
    },
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(
    (await f.call("/api/workflow?project=acceptance")).body.workflow.max_rounds,
    5,
  );
});

test("a card's own budget takes any positive integer or unlimited, in every read", async (t) => {
  const f = await fixture();
  t.after(() => f.close());

  // A number far above the old 50 cap: the card may be looser than the board.
  const long = await createWork(f, "workflow/card-budget", { max_rounds: 500 });
  assert.equal(long.status, 200, JSON.stringify(long.body));
  const longId = long.body.card.id;
  assert.equal(long.body.card.max_rounds, 500);
  assert.equal(long.body.card.max_rounds_unlimited, false);
  assert.equal(long.body.card.max_rounds_own, 500);
  assert.equal(long.body.card.max_rounds_own_unlimited, false);

  assert.equal((await patch(f, longId, ADMIN, { stage: "claimed" })).status, 200);
  const finiteEvent = (
    await f.call(`/api/workflow/events?card_id=${longId}`)
  ).body.events.at(-1);
  assert.equal(finiteEvent.max_rounds, 500);
  assert.equal(finiteEvent.max_rounds_unlimited, false);

  // The same word the board definition accepts, on the card itself.
  const noFuse = await createWork(f, "workflow/card-no-fuse", {
    max_rounds: "unlimited",
  });
  assert.equal(noFuse.status, 200, JSON.stringify(noFuse.body));
  const id = noFuse.body.card.id;
  assert.equal(noFuse.body.card.max_rounds, null);
  assert.equal(noFuse.body.card.max_rounds_unlimited, true);
  assert.equal(noFuse.body.card.max_rounds_own_unlimited, true);
  assert.equal(noFuse.body.card.rounds_remaining, null);

  assert.equal((await patch(f, id, ADMIN, { stage: "claimed" })).status, 200);
  const unlimitedEvent = (
    await f.call(`/api/workflow/events?card_id=${id}`)
  ).body.events.at(-1);
  assert.equal(unlimitedEvent.max_rounds, null);
  assert.equal(unlimitedEvent.max_rounds_unlimited, true);

  // The directory page and the snapshot must not describe that budget
  // differently from the card detail.
  const listed = (
    await f.call("/api/cards?work_key=workflow/card-no-fuse")
  ).body.cards.find((c) => c.id === id);
  assert.equal(listed.max_rounds, null);
  assert.equal(listed.max_rounds_unlimited, true);
  assert.equal(listed.rounds_remaining, null);
  const onBoard = (await f.call("/api/board")).body.cards.find(
    (c) => c.id === id,
  );
  assert.equal(onBoard.max_rounds_unlimited, true);

  // Saving the card again keeps its own "no limit": the numeric override
  // field cannot carry the word, so the flag has to survive the round-trip.
  const edited = await patch(f, id, ADMIN, { body: "no fuse, still" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.card.max_rounds_unlimited, true);
  assert.equal(edited.body.card.max_rounds_own_unlimited, true);

  // Empty still inherits, and a budget nobody can use is still refused.
  const inherit = await createWork(f, "workflow/card-inherit", {
    max_rounds: "",
  });
  assert.equal(inherit.status, 200, JSON.stringify(inherit.body));
  assert.equal(inherit.body.card.max_rounds, 5);
  assert.equal(inherit.body.card.max_rounds_own, null);
  assert.equal(inherit.body.card.max_rounds_own_unlimited, false);

  const zero = await createWork(f, "workflow/card-zero", { max_rounds: 0 });
  assert.equal(zero.status, 400);
  assert.equal(zero.body.error.code, "invalid_max_rounds");
});

test("a human gate stops agents from promoting merged or deployed", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const { actor, token } = await f.addActor("workflow-agent");
  const created = await createWork(
    f,
    "workflow/human-gate",
    { body: "shipped" },
    token,
  );
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.card.id;
  assert.equal(created.body.card.owner_id, actor.id);

  for (const stage of ["claimed", "working", "in_review", "approved"])
    assert.equal(
      (await patch(f, id, token, { stage })).status,
      200,
      `agent should reach ${stage}`,
    );

  // Merging is not a deployment decision: an agent that merged its own
  // reviewed PR records it without the owner key.
  const merged = await patch(f, id, token, { stage: "merged" });
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.equal(merged.body.card.stage, "merged");

  // Deployment keeps the gate.
  const blocked = await patch(f, id, token, { stage: "deployed" });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, "human_gate_required");
  assert.equal(blocked.body.error.human_gate, true);

  const human = await patch(f, id, ADMIN, { stage: "deployed" });
  assert.equal(human.status, 200, JSON.stringify(human.body));
  assert.equal(human.body.card.stage, "deployed");

  // Creation straight onto a gated stage is refused for agents too.
  const jump = await f.call("/api/cards", {
    token,
    method: "POST",
    body: await f.work("workflow/human-gate-create", {
      body: "x",
      stage: "deployed",
    }),
  });
  assert.equal(jump.status, 403);
  assert.equal(jump.body.error.code, "human_gate_required");
});

test("transition events are monotonic, keyed by revision and never duplicated", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/events", {
    body: "body",
    implementer: "kqs@HASHI8",
    reviewer: "reviewer@HASHI6",
    tester: "tester@HASHI5",
    head_sha: "0123456789abcdef0123456789abcdef01234567",
    test_env: "HASHI6",
  });
  const id = created.body.card.id;

  const key = "events-fixed-key-0001";
  const base = (await f.call(`/api/cards/${id}`)).body.card.revision;
  const body = { expected_revision: base, changes: { stage: "claimed" } };
  const first = await f.call(`/api/cards/${id}`, {
    method: "PATCH",
    key,
    body,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  // The identical request with the identical key replays the stored response,
  // so one revision can never produce two events.
  const replay = await f.call(`/api/cards/${id}`, {
    method: "PATCH",
    key,
    body,
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, first.body);

  for (const stage of ["working", "in_review"]) {
    const moved = await patch(f, id, ADMIN, { stage });
    assert.equal(moved.status, 200);
  }

  const feed = await f.call(`/api/workflow/events?card_id=${id}`);
  assert.equal(feed.status, 200);
  assert.equal(feed.body.events.length, 3);
  const seqs = feed.body.events.map((e) => e.seq);
  assert.deepEqual(
    seqs,
    [...seqs].sort((a, b) => a - b),
  );
  assert.equal(new Set(seqs).size, seqs.length);

  const [claimed, working, review] = feed.body.events;
  assert.equal(claimed.from_stage, "initiated");
  assert.equal(claimed.to_stage, "claimed");
  assert.equal(working.to_stage, "working");
  assert.equal(review.to_stage, "in_review");
  assert.equal(review.event_id, `${id}:${review.revision}`);
  assert.equal(review.work_key, "workflow/events");
  assert.equal(review.project, "acceptance");
  assert.equal(review.category, "active");
  assert.equal(review.round, 1);
  assert.equal(review.max_rounds, 5);
  assert.equal(review.actor, "human-owner");
  assert.equal(review.implementer, "kqs@HASHI8");
  assert.equal(review.reviewer, "reviewer@HASHI6");
  assert.equal(review.tester, "tester@HASHI5");
  assert.equal(review.test_env, "HASHI6");
  assert.equal(review.head_sha, "0123456789abcdef0123456789abcdef01234567");
  assert.equal(typeof review.next_step, "string");
  assert.equal(typeof review.at, "string");

  // Cursor paging never rewinds or repeats.
  const page = await f.call(
    `/api/workflow/events?card_id=${id}&after=${claimed.seq}&limit=1`,
  );
  assert.equal(page.body.events.length, 1);
  assert.equal(page.body.events[0].seq, working.seq);
  assert.equal(page.body.next_cursor, working.seq);
  assert.equal(page.body.has_more, true);

  // A rejected transition writes no event.
  const before = (await f.call(`/api/workflow/events?card_id=${id}`)).body
    .events.length;
  assert.equal((await patch(f, id, ADMIN, { stage: "initiated" })).status, 409);
  assert.equal(
    (await f.call(`/api/workflow/events?card_id=${id}`)).body.events.length,
    before,
  );
});

test("workflow edits need the human owner, a fresh version and a valid graph", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const { token } = await f.addActor("workflow-editor");
  const current = (await f.call("/api/workflow")).body.workflow;

  const denied = await f.call("/api/workflow", {
    token,
    method: "PUT",
    body: { expected_version: current.version, max_rounds: 2 },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "admin_required");

  const stale = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: current.version + 5, max_rounds: 2 },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "workflow_conflict");

  const dangling = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: current.version,
      stages: current.stages.map((s) =>
        s.key === "initiated"
          ? { ...s, allowed_next: [...s.allowed_next, "ghost"] }
          : s,
      ),
    },
  });
  assert.equal(dangling.status, 400);
  assert.equal(dangling.body.error.code, "invalid_workflow");
  assert.match(dangling.body.error.message, /ghost/);

  const zero = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: current.version, max_rounds: 0 },
  });
  assert.equal(zero.status, 400);
  assert.equal(zero.body.error.code, "invalid_max_rounds");

  const duplicate = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: current.version,
      stages: [...current.stages, { ...current.stages[0] }],
    },
  });
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.body.error.code, "invalid_workflow");
});

test("a deprecated stage cannot be entered but existing cards stay readable", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const current = (await f.call("/api/workflow")).body.workflow;
  const deprecated = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: current.version,
      stages: current.stages.map((s) =>
        s.key === "claimed" ? { ...s, deprecated: true } : s,
      ),
    },
  });
  assert.equal(deprecated.status, 200, JSON.stringify(deprecated.body));

  const created = await createWork(f, "workflow/deprecated");
  const blocked = await patch(f, created.body.card.id, ADMIN, {
    stage: "claimed",
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, "stage_deprecated");

  // A card that sits on the deprecated stage can still be read and moved out.
  const legacy = await createWork(f, "workflow/deprecated-read");
  f.store.save("card", {
    ...f.store.get(legacy.body.card.id),
    stage: "claimed",
    round: 1,
    status: "in_progress",
  });
  const read = await f.call(`/api/cards/${legacy.body.card.id}`);
  assert.equal(read.body.card.stage, "claimed");
  assert.equal(read.body.card.stage_deprecated, true);
  const moved = await patch(f, legacy.body.card.id, ADMIN, {
    stage: "working",
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
});

test("snapshot and card directory expose the resolved stage display fields", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/projection", {
    body: "body",
    head_sha: "abcdef1234567",
  });
  const id = created.body.card.id;

  const snapshot = await f.call("/api/board");
  const fromBoard = snapshot.body.cards.find((c) => c.id === id);
  assert.equal(fromBoard.stage, "initiated");
  assert.equal(fromBoard.stage_label, "已立项");
  assert.equal(fromBoard.round, 1);
  assert.equal(fromBoard.max_rounds, 5);
  // Five round-trips are still available before any rework happened.
  assert.equal(fromBoard.rounds_remaining, 5);
  assert.equal(snapshot.body.workflow.initial, "initiated");
  assert.ok(snapshot.body.workflow.stages.length >= 12);

  const compact = await f.call("/api/board?compact=1");
  assert.equal(compact.body.workflow.max_rounds, 5);
  assert.equal(compact.body.workflow.stages, undefined);
  assert.equal(
    compact.body.cards.find((c) => c.id === id).stage_label,
    "已立项",
  );

  const directory = await f.call("/api/cards?work_key=workflow/projection");
  const listed = directory.body.cards[0];
  assert.equal(listed.stage, "initiated");
  // `round` 1 means no round-trip has been spent yet, so all five remain.
  assert.equal(listed.rounds_remaining, 5);
  assert.equal(listed.head_sha, "abcdef1234567");
});

// ---------------------------------------------------------------------------
// Review round 2: the seven blocking findings.
// ---------------------------------------------------------------------------

const stagesNow = async (f, project = "") =>
  (
    await f.call(
      `/api/workflow${project ? `?project=${encodeURIComponent(project)}` : ""}`,
    )
  ).body.workflow;
const putWorkflow = async (f, body) =>
  f.call("/api/workflow", { method: "PUT", body });
const versionNow = async (f) =>
  (await f.call("/api/workflow")).body.workflow.version;

test("workflow reads need the same identity as the board in key and lan mode", async (t) => {
  const keyed = await fixture();
  t.after(() => keyed.close());
  const anon = await keyed.call("/api/workflow", { token: "" });
  assert.equal(anon.status, 401);
  assert.equal(anon.body.error.code, "unauthorized");
  assert.equal(
    (await keyed.call("/api/workflow/events", { token: "" })).status,
    401,
  );
  assert.equal((await keyed.call("/api/board", { token: "" })).status, 401);
  assert.equal((await keyed.call("/api/workflow")).status, 200);

  const lan = await fixture({ accessMode: "lan" });
  t.after(() => lan.close());
  assert.equal((await lan.call("/api/workflow", { token: "" })).status, 200);
  assert.equal(
    (await lan.call("/api/workflow/events", { token: "" })).status,
    200,
  );
});

test("editing only a project budget keeps the project stages and initial", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const base = await stagesNow(f);
  const stages = [
    ...base.stages,
    {
      key: "project_start",
      label: "项目起点",
      label_en: "Project start",
      category: "active",
      status: "planned",
      allowed_next: ["working"],
      human_gate: false,
      counts_round: false,
    },
  ];
  const first = await putWorkflow(f, {
    expected_version: base.version,
    project: "phase2",
    stages,
    initial: "project_start",
    max_rounds: 5,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));

  const created = await f.call("/api/cards", {
    method: "POST",
    body: await f.work("workflow/project-start", { project: "phase2" }),
  });
  assert.equal(
    created.body.card.stage,
    "project_start",
    JSON.stringify(created.body),
  );

  // A later budget-only edit must not drop the override's own stages/initial.
  const second = await putWorkflow(f, {
    expected_version: await versionNow(f),
    project: "phase2",
    max_rounds: 2,
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const resolved = await stagesNow(f, "phase2");
  assert.equal(resolved.scope, "project");
  assert.equal(resolved.initial, "project_start");
  assert.equal(resolved.max_rounds, 2);
  assert.ok(resolved.stages.some((s) => s.key === "project_start"));

  const moved = await patch(f, created.body.card.id, ADMIN, {
    stage: "working",
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.card.stage, "working");
});

test("a definition that would strand an existing card is rejected", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/stranded");
  const id = created.body.card.id;
  await patch(f, id, ADMIN, { stage: "claimed" });

  const stages = (await stagesNow(f)).stages
    .filter((s) => s.key !== "claimed")
    .map((s) => ({
      ...s,
      allowed_next: s.allowed_next.filter((n) => n !== "claimed"),
    }));
  const res = await putWorkflow(f, {
    expected_version: await versionNow(f),
    stages,
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "workflow_strands_cards");
  assert.match(res.body.error.message, /claimed/);

  // The stored definition is untouched, so the card still moves.
  const moved = await patch(f, id, ADMIN, { stage: "working" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
});

test("the board and the card detail agree on a project-specific stage and budget", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const base = await stagesNow(f);
  const stages = [
    ...base.stages,
    {
      key: "project_start",
      label: "项目起点",
      label_en: "Project start",
      category: "active",
      status: "planned",
      allowed_next: ["working"],
      human_gate: false,
      counts_round: false,
    },
  ];
  const put = await putWorkflow(f, {
    expected_version: base.version,
    project: "phase2",
    stages,
    initial: "project_start",
    max_rounds: 5,
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const created = await f.call("/api/cards", {
    method: "POST",
    body: await f.work("workflow/projection-phase2", { project: "phase2" }),
  });
  const id = created.body.card.id;

  const unfiltered = await f.call("/api/board");
  const onBoard = unfiltered.body.cards.find((c) => c.id === id);
  const detail = await f.call(`/api/cards/${id}`);
  assert.equal(onBoard.stage, "project_start");
  assert.equal(onBoard.max_rounds, 5);
  assert.equal(onBoard.stage, detail.body.card.stage);
  assert.equal(onBoard.max_rounds, detail.body.card.max_rounds);

  // Relabelling is visible on the board without rewriting the card.
  const relabelled = stages.map((s) =>
    s.key === "project_start" ? { ...s, label: "项目开始" } : s,
  );
  const edit = await putWorkflow(f, {
    expected_version: await versionNow(f),
    project: "phase2",
    stages: relabelled,
    initial: "project_start",
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  const after = await f.call("/api/board");
  assert.equal(
    after.body.cards.find((c) => c.id === id).stage_label,
    "项目开始",
  );
});

test("the fuse lands on the configured halted stage and the definition must keep one", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const base = await stagesNow(f);

  const gated = base.stages.map((s) =>
    s.key === "blocked" ? { ...s, human_gate: true } : s,
  );
  const refused = await putWorkflow(f, {
    expected_version: base.version,
    stages: gated,
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "invalid_workflow");
  assert.match(refused.body.error.message, /halted/);

  const renamed = base.stages.map((s) => ({
    ...(s.key === "blocked"
      ? { ...s, key: "paused", label: "已暂停", label_en: "Paused" }
      : s),
    allowed_next: s.allowed_next.map((n) => (n === "blocked" ? "paused" : n)),
  }));
  const put = await putWorkflow(f, {
    expected_version: await versionNow(f),
    stages: renamed,
    max_rounds: 1,
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));

  const created = await createWork(f, "workflow/fuse-target");
  const id = created.body.card.id;
  await patch(f, id, ADMIN, { stage: "claimed" });
  await patch(f, id, ADMIN, { stage: "working" });
  await patch(f, id, ADMIN, { stage: "in_review" });
  // One unit is one complete round-trip, so the first return still travels and
  // only the second one is fused into the renamed halted stage.
  const first = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(first.body.card.stage, "changes_requested");
  await patch(f, id, ADMIN, { stage: "in_review" });
  const fused = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(fused.status, 200, JSON.stringify(fused.body));
  assert.equal(fused.body.card.stage, "paused");
  assert.equal(fused.body.card.status, "blocked");
  assert.equal(fused.body.transition.fused, true);
  assert.match(fused.body.card.blocker, /paused/);
});

test("a budget cleared in the same edit is already in force, and the fuse reason survives", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/budget-edit", {
    max_rounds: 1,
  });
  const id = created.body.card.id;
  assert.equal(created.body.card.max_rounds, 1);
  await patch(f, id, ADMIN, { stage: "claimed" });
  await patch(f, id, ADMIN, { stage: "working" });
  await patch(f, id, ADMIN, {
    stage: "in_review",
    blocker: "waiting on vendor",
  });

  // The card's single unit pays for the first return, which is complete.
  const first = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.card.round, 2);
  assert.equal(first.body.card.rounds_remaining, 0);
  await patch(f, id, ADMIN, { stage: "in_review" });

  // Clearing the card budget inherits the workflow's 5 in this very move, so
  // the second return travels instead of being fused by the exhausted unit.
  const moved = await patch(f, id, ADMIN, {
    stage: "changes_requested",
    max_rounds: "",
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.card.stage, "changes_requested");
  assert.equal(moved.body.card.round, 3);
  assert.equal(moved.body.card.max_rounds, 5);
  assert.equal(moved.body.transition.fused, undefined);

  // Now fuse for real: back to a single unit with an existing blocker, so the
  // third return exceeds it.
  await patch(f, id, ADMIN, { max_rounds: 1 });
  await patch(f, id, ADMIN, { stage: "working" });
  await patch(f, id, ADMIN, { stage: "in_review" });
  const fused = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(fused.status, 200, JSON.stringify(fused.body));
  assert.equal(fused.body.card.stage, "blocked");
  assert.match(fused.body.card.blocker, /exceeded max_rounds 1/);
  assert.match(fused.body.card.blocker, /waiting on vendor/);
});

test("a fused card can leave the halted stage without another round or a self-transition", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/fuse-exit", { max_rounds: 1 });
  const id = created.body.card.id;
  await patch(f, id, ADMIN, { stage: "claimed" });
  await patch(f, id, ADMIN, { stage: "working" });
  await patch(f, id, ADMIN, { stage: "in_review" });
  // The one-unit budget pays for the first return; the second one is fused.
  await patch(f, id, ADMIN, { stage: "changes_requested" });
  await patch(f, id, ADMIN, { stage: "in_review" });
  const fused = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(fused.body.card.stage, "blocked");
  const round = fused.body.card.round;

  const left = await patch(f, id, ADMIN, {
    stage: "archived",
    body: "wrapped up",
  });
  assert.equal(left.status, 200, JSON.stringify(left.body));
  assert.equal(left.body.card.stage, "archived");
  assert.equal(left.body.card.round, round);
  assert.equal(left.body.transition.from_stage, "blocked");
  assert.equal(left.body.transition.to_stage, "archived");

  const events = await f.call(`/api/workflow/events?card_id=${id}`);
  assert.equal(
    events.body.events.filter(
      (e) => e.from_stage === "blocked" && e.to_stage === "blocked",
    ).length,
    0,
  );
});

test("stage and coarse status never contradict each other on save", async (t) => {
  const f = await fixture();
  t.after(() => f.close());

  const done = await createWork(f, "workflow/status-done", {
    status: "done",
    body: "result recorded",
  });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.card.stage, "completed");
  assert.equal(done.body.card.status, "done");

  const working = await createWork(f, "workflow/status-working", {
    stage: "working",
  });
  assert.equal(working.body.card.stage, "working");
  assert.equal(working.body.card.status, "in_progress");

  const id = working.body.card.id;
  const blocked = await patch(f, id, ADMIN, {
    status: "blocked",
    blocker: "operator unavailable",
  });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.card.stage, "blocked");
  assert.equal(blocked.body.card.status, "blocked");
  assert.equal(blocked.body.transition.from_stage, "working");
  assert.equal(blocked.body.transition.entry, "status");

  const detail = await f.call(`/api/cards/${id}`);
  assert.equal(detail.body.card.stage, "blocked");
  assert.equal(detail.body.card.status, "blocked");
});

test("a cursor behind the retained event window is told it expired", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const db = f.store.db;
  const insert = db.prepare(
    "INSERT INTO workflow_events(card_id,revision,document) VALUES(?,?,?)",
  );
  for (let i = 1; i <= 5003; i++)
    insert.run(
      "synthetic",
      i,
      JSON.stringify({ seq: i, card_id: "synthetic", revision: i }),
    );

  f.store.prune(Date.now());

  const resumed = await f.call("/api/workflow/events?after=0");
  assert.equal(resumed.status, 200);
  assert.ok(resumed.body.gap, "an expired cursor must be reported as a gap");
  assert.equal(resumed.body.gap.after, 0);
  assert.equal(resumed.body.gap.until, 3);
  assert.equal(resumed.body.gap.skipped, 3);
  assert.match(resumed.body.resync, /api\/board/);
  assert.equal(resumed.body.oldest_seq, 4);
  assert.equal(resumed.body.events[0].seq, 4);

  const fresh = await f.call("/api/workflow/events?after=3");
  assert.equal(fresh.body.gap, undefined);
  assert.equal(fresh.body.events[0].seq, 4);
});

test("the legacy status entry grants no permission a gated stage would refuse", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const { token } = await f.addActor("status-agent");
  // Put a human gate on a stage the coarse status field can reach on its own.
  const stages = (await stagesNow(f)).stages.map((s) =>
    s.key === "completed" ? { ...s, human_gate: true } : s,
  );
  const saved = await putWorkflow(f, {
    expected_version: await versionNow(f),
    stages,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const created = await createWork(
    f,
    "workflow/status-gate",
    { body: "x" },
    token,
  );
  const id = created.body.card.id;
  for (const stage of ["claimed", "working", "in_review", "approved"]) {
    const step = await patch(f, id, token, { stage });
    assert.equal(step.status, 200, `${stage}: ${JSON.stringify(step.body)}`);
  }

  const byStage = await patch(f, id, token, { stage: "completed" });
  assert.equal(byStage.status, 403);
  assert.equal(byStage.body.error.code, "human_gate_required");

  // The coarse field must not be a side door into the same stage.
  const byStatus = await patch(f, id, token, { status: "done" });
  assert.equal(byStatus.status, 403, JSON.stringify(byStatus.body));
  assert.equal(byStatus.body.error.code, "human_gate_required");
  assert.equal(byStatus.body.error.stage, "completed");

  const after = await f.call(`/api/cards/${id}`);
  assert.equal(after.body.card.stage, "approved");
  assert.equal(after.body.card.status, "in_progress");
  const events = (await f.call("/api/workflow/events?after=0")).body.events;
  assert.equal(
    events.filter((e) => e.card_id === id && e.to_stage === "completed").length,
    0,
    "a refused move must not leave a transition event behind",
  );

  // A human still walks through the gate, through either entry point.
  const human = await patch(f, id, ADMIN, { status: "done" });
  assert.equal(human.status, 200, JSON.stringify(human.body));
  assert.equal(human.body.card.stage, "completed");
  assert.equal(human.body.transition.entry, "status");
});

test("deprecating a card's only next stage is refused instead of stranding it", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const base = (await stagesNow(f)).stages;
  const extended = [
    ...base,
    {
      key: "handoff",
      label: "交接",
      label_en: "Hand-off",
      category: "active",
      status: "in_progress",
      allowed_next: ["qa"],
    },
    {
      key: "qa",
      label: "质检",
      label_en: "QA",
      category: "active",
      status: "in_progress",
      allowed_next: ["blocked"],
    },
  ];
  const seeded = await putWorkflow(f, {
    expected_version: await versionNow(f),
    stages: extended,
  });
  assert.equal(seeded.status, 200, JSON.stringify(seeded.body));
  const created = await createWork(f, "workflow/only-next", {
    body: "x",
    stage: "handoff",
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.card.id;

  // Hand-off can only reach the stage that is about to be deprecated, so
  // accepting this definition would leave the card with nowhere to go.
  const refused = await putWorkflow(f, {
    expected_version: await versionNow(f),
    stages: extended.map((s) =>
      s.key === "qa" ? { ...s, deprecated: true } : s,
    ),
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error.code, "workflow_strands_cards");
  assert.match(refused.body.error.message, /workflow\/only-next/);
  assert.match(refused.body.error.message, /handoff/);

  // The stored definition is untouched, so the card still reaches its stage.
  const moved = await patch(f, id, ADMIN, { stage: "qa" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));

  // Deprecating a stage some other live target can replace is still allowed.
  const ok = await putWorkflow(f, {
    expected_version: await versionNow(f),
    stages: extended.map((s) =>
      s.key === "working" ? { ...s, deprecated: true } : s,
    ),
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

test("a card carries its own budget apart from the inherited one", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const inherited = await createWork(f, "workflow/own-budget-inherit");
  assert.equal(inherited.body.card.max_rounds, 5);
  assert.equal(inherited.body.card.max_rounds_own, null);
  const own = await createWork(f, "workflow/own-budget-set", { max_rounds: 7 });
  assert.equal(own.body.card.max_rounds_own, 7);

  // Raising the project budget must be visible without re-reading the card:
  // the resolved number moves, the card's own override does not.
  const raised = await putWorkflow(f, {
    expected_version: await versionNow(f),
    project: "acceptance",
    max_rounds: 8,
  });
  assert.equal(raised.status, 200, JSON.stringify(raised.body));
  const workflow = await stagesNow(f, "acceptance");
  assert.equal(workflow.max_rounds, 8);
  const inheritCard = await f.call(`/api/cards/${inherited.body.card.id}`);
  assert.equal(inheritCard.body.card.max_rounds_own, null);
  const ownCard = await f.call(`/api/cards/${own.body.card.id}`);
  assert.equal(
    ownCard.body.card.max_rounds,
    7,
    "an override outlives the project budget",
  );
});
test("a coarse status cannot jump the stage graph", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/status-graph", {
    body: "x",
  });
  const id = created.body.card.id;
  assert.equal(created.body.card.stage, "initiated");

  // initiated cannot reach completed in one hop, whichever field asks for it.
  const byStage = await patch(f, id, ADMIN, { stage: "completed" });
  assert.equal(byStage.status, 409);
  assert.equal(byStage.body.error.code, "invalid_transition");

  const byStatus = await patch(f, id, ADMIN, { status: "done" });
  assert.equal(byStatus.status, 409, JSON.stringify(byStatus.body));
  assert.equal(byStatus.body.error.code, "invalid_transition");
  assert.deepEqual(byStatus.body.error.allowed_next, [
    "claimed",
    "working",
    "blocked",
    "archived",
  ]);

  const untouched = await f.call(`/api/cards/${id}`);
  assert.equal(untouched.body.card.stage, "initiated");
  assert.equal(untouched.body.card.status, "planned");
  const after = (await f.call("/api/workflow/events?after=0")).body.events;
  assert.equal(
    after.filter((e) => e.card_id === id).length,
    0,
    "a refused move must not leave an event",
  );

  // The same status walks in as soon as the graph allows the hop.
  for (const stage of ["claimed", "working", "in_review", "approved"]) {
    const step = await patch(f, id, ADMIN, { stage });
    assert.equal(step.status, 200, `${stage}: ${JSON.stringify(step.body)}`);
  }
  const done = await patch(f, id, ADMIN, {
    status: "done",
    body: "finished",
  });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.card.stage, "completed");
  assert.equal(done.body.card.status, "done");
  assert.equal(done.body.transition.entry, "status");
});

test("a stage and a status sent in one edit must agree", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/both-fields", {
    stage: "working",
  });
  const id = created.body.card.id;
  assert.equal(created.body.card.status, "in_progress");

  const conflict = await patch(f, id, ADMIN, {
    stage: "working",
    status: "blocked",
    blocker: "operator away",
  });
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
  assert.equal(conflict.body.error.code, "status_stage_conflict");
  const kept = await f.call(`/api/cards/${id}`);
  assert.equal(kept.body.card.stage, "working");
  assert.equal(kept.body.card.status, "in_progress");
  assert.equal(kept.body.card.blocker, "");

  const agreed = await patch(f, id, ADMIN, {
    stage: "blocked",
    status: "blocked",
    blocker: "operator away",
  });
  assert.equal(agreed.status, 200, JSON.stringify(agreed.body));
  assert.equal(agreed.body.card.stage, "blocked");
  assert.equal(agreed.body.card.status, "blocked");
});

test("the event reports the budget this edit leaves in force", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/budget-event", {
    stage: "working",
    max_rounds: 2,
  });
  const id = created.body.card.id;
  assert.equal(created.body.card.max_rounds, 2);

  const moved = await patch(f, id, ADMIN, {
    status: "blocked",
    blocker: "waiting",
    max_rounds: 7,
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.card.max_rounds, 7);
  assert.equal(moved.body.transition.max_rounds, 7);
  assert.equal(moved.body.transition.entry, "status");

  const events = (await f.call(`/api/workflow/events?card_id=${id}`)).body
    .events;
  const last = events.at(-1);
  assert.equal(last.to_stage, "blocked");
  assert.equal(
    last.max_rounds,
    7,
    "a consumer must not read the stale budget from the event",
  );
});

test("a legacy card's first stage pick walks the graph and records the move", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const agent = await f.addActor("legacy first pick");
  const id = randomUUID();
  // A row written before the feature: coarse status only, edited by an agent.
  f.store.save("card", {
    kind: "work",
    work_key: "workflow/legacy-first-pick",
    title: "旧卡首次选阶段",
    body: "old body",
    project: "acceptance",
    status: "in_progress",
    next_step: "",
    blocker: "",
    repository: "",
    branch: "",
    instance: "",
    pr_url: "",
    merge_status: "not_opened",
    asset_id: "",
    announcement: false,
    id,
    owner_id: agent.actor.id,
    created_by: "human-owner",
    revision: 1,
    layout_revision: 1,
    position: { x: 0, y: 0 },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    updated_by: "human-owner",
    archived_at: null,
  });

  // A coarse-status-only edit is still an ordinary content edit.
  const content = await patch(f, id, agent.token, { title: "只改内容" });
  assert.equal(content.status, 200, JSON.stringify(content.body));
  assert.equal(f.store.get(id).stage, undefined);

  // The first explicit pick must not skip the graph into a gated stage.
  const gated = await patch(f, id, agent.token, { stage: "merged" });
  assert.equal(gated.status, 409, JSON.stringify(gated.body));
  assert.equal(gated.body.error.code, "invalid_transition");
  assert.equal(f.store.get(id).stage, undefined);
  assert.equal(
    (await f.call(`/api/workflow/events?card_id=${id}`)).body.events.length,
    0,
    "a refused first pick must not leave a transition event behind",
  );

  // A legal first move is judged from the stage its coarse status resolves to,
  // and leaves the same event a card with a stored stage would.
  const moved = await patch(f, id, agent.token, { stage: "in_review" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.card.stage, "in_review");
  assert.equal(f.store.get(id).stage, "in_review");
  let events = (await f.call(`/api/workflow/events?card_id=${id}`)).body.events;
  assert.equal(events.length, 1, "the first move must be observable to HAL");
  assert.equal(events[0].from_stage, "working");
  assert.equal(events[0].to_stage, "in_review");

  // The agent records its own merge, and the deployment gate still stops it on
  // that same card.
  assert.equal(
    (await patch(f, id, agent.token, { stage: "approved" })).status,
    200,
  );
  assert.equal(
    (await patch(f, id, agent.token, { stage: "merged" })).status,
    200,
  );
  const gate = await patch(f, id, agent.token, { stage: "deployed" });
  assert.equal(gate.status, 403, JSON.stringify(gate.body));
  assert.equal(gate.body.error.code, "human_gate_required");
  events = (await f.call(`/api/workflow/events?card_id=${id}`)).body.events;
  assert.equal(events.at(-1).to_stage, "merged");
});

test("an empty stage follows the work status instead of skipping the check", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/auto-stage", {
    stage: "working",
  });
  const id = created.body.card.id;

  // The detail panel's "（按工作状态自动）" sends an empty stage with the
  // status; it must resolve to that status's stage and pass the same check.
  const blocked = await patch(f, id, ADMIN, {
    stage: "",
    status: "blocked",
    blocker: "waiting on review",
  });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.card.stage, "blocked");
  assert.equal(blocked.body.card.status, "blocked");
  assert.equal(blocked.body.card.blocker, "waiting on review");
  assert.equal(blocked.body.transition.from_stage, "working");
  assert.equal(blocked.body.transition.entry, "status");

  const events = (await f.call(`/api/workflow/events?card_id=${id}`)).body
    .events;
  assert.equal(events.length, 1);
  assert.equal(events[0].to_stage, "blocked");

  // Picking "auto" without changing the status asks for no move at all.
  const still = await patch(f, id, ADMIN, { stage: "" });
  assert.equal(still.status, 200, JSON.stringify(still.body));
  assert.equal(still.body.card.stage, "blocked");
  assert.equal(still.body.transition, undefined);
  assert.equal(
    (await f.call(`/api/workflow/events?card_id=${id}`)).body.events.length,
    1,
  );
});

test("flexible mode records any move and refuses nothing", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const initial = await f.call("/api/workflow");
  const stages = initial.body.workflow.stages.map((stage) =>
    stage.key === "working"
      ? { ...stage, allowed_next: [...stage.allowed_next, "shelved"] }
      : stage,
  );
  stages.push({
    key: "shelved",
    label: "已搁置",
    label_en: "Shelved",
    category: "active",
    status: "in_progress",
    allowed_next: ["working"],
    human_gate: false,
    counts_round: false,
    deprecated: true,
  });
  const switched = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: initial.body.workflow.version,
      mode: "flexible",
      max_rounds: 1,
      stages,
    },
  });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(switched.body.workflow.mode, "flexible");
  assert.equal((await f.call("/api/workflow")).body.workflow.mode, "flexible");

  const { token } = await f.addActor("flexible-agent");
  const created = await createWork(
    f,
    "workflow/flexible",
    { body: "recorded result" },
    token,
  );
  const card = created.body.card;
  assert.equal(card.workflow_mode, "flexible");
  assert.equal(card.stage, "initiated");
  const id = card.id;

  // An agent jumps straight into a human-gated terminal stage, walks backwards,
  // then lands on a deprecated stage. Nothing is refused and nothing needs
  // approval, because the stage is a status here, not a gate.
  for (const stage of [
    "merged",
    "blocked",
    "shelved",
    "approved",
    "initiated",
  ]) {
    const moved = await patch(f, id, token, {
      stage,
      // A blocked card must still say why: that is card content, not a gate.
      ...(stage === "blocked" ? { blocker: "waiting on hardware" } : {}),
    });
    assert.equal(moved.status, 200, `${stage}: ${JSON.stringify(moved.body)}`);
    assert.equal(moved.body.card.stage, stage);
  }
  // The coarse status still follows the stage, so readers keep a real status.
  const merged = await patch(f, id, token, { stage: "merged" });
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.equal(merged.body.card.status, "done");
  assert.equal(merged.body.card.workflow_mode, "flexible");

  // A status-only edit still works and still derives a stage.
  const byStatus = await patch(f, id, token, { status: "in_progress" });
  assert.equal(byStatus.status, 200, JSON.stringify(byStatus.body));
  assert.equal(byStatus.body.card.status, "in_progress");

  // max_rounds is 1 and changes_requested spends a round: strict mode would
  // fuse here. Flexible mode counts the round and lets the card stand.
  const rework = await patch(f, id, token, { stage: "changes_requested" });
  assert.equal(rework.status, 200, JSON.stringify(rework.body));
  assert.equal(rework.body.card.stage, "changes_requested");
  assert.equal(rework.body.card.round, 2);
  assert.equal(rework.body.transition.fused, undefined);
  assert.equal(rework.body.transition.reason, undefined);
  // No fuse reason was written; the card keeps its own blocker text.
  assert.equal(rework.body.card.blocker, "waiting on hardware");
  // Back to work and into rework again: still counted, still never fused.
  assert.equal((await patch(f, id, token, { stage: "working" })).status, 200);
  const again = await patch(f, id, token, { stage: "changes_requested" });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.card.round, 3);
  assert.equal(again.body.transition.fused, undefined);

  // Every move was recorded, and each event says which mode allowed it.
  const feed = await f.call(`/api/workflow/events?card_id=${id}`);
  assert.equal(feed.status, 200);
  assert.ok(feed.body.events.length >= 7);
  for (const event of feed.body.events) {
    assert.equal(event.mode, "flexible");
  }
  assert.ok(feed.body.events.some((e) => e.to_stage === "merged"));
  assert.ok(feed.body.events.some((e) => e.from_stage === "initiated"));
});

test("flexible mode refuses no move but still keeps every card on a defined stage", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const version = (await f.call("/api/workflow")).body.workflow.version;
  const flexible = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: version, mode: "flexible" },
  });
  assert.equal(flexible.status, 200, JSON.stringify(flexible.body));

  const { token } = await f.addActor("flexible-reference");
  const created = await createWork(
    f,
    "workflow/flexible-reference",
    { body: "recorded result" },
    token,
  );
  const id = created.body.card.id;
  assert.equal((await patch(f, id, token, { stage: "merged" })).status, 200);

  // Every "merged" reference has to go with the stage, so the only thing left
  // to object to is the card that stands on it.
  const withoutMerged = (workflow) => {
    const keys = new Set(
      workflow.stages.filter((s) => s.key !== "merged").map((s) => s.key),
    );
    return workflow.stages
      .filter((s) => s.key !== "merged")
      .map((s) => ({
        ...s,
        allowed_next: s.allowed_next.filter((key) => keys.has(key)),
      }));
  };

  // Removing a stage a live card stands on leaves that card naming a stage the
  // board cannot resolve: it could neither be read truthfully nor moved again.
  // That is reference integrity, not a transition rule, so it still applies.
  const removed = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: flexible.body.version,
      stages: withoutMerged(flexible.body.workflow),
    },
  });
  assert.equal(removed.status, 409, JSON.stringify(removed.body));
  assert.equal(removed.body.error.code, "workflow_strands_cards");
  assert.match(removed.body.error.message, /workflow\/flexible-reference/);

  // The stored definition is untouched, so the card still reads its own stage
  // and still moves wherever it is asked to go.
  const read = await f.call(`/api/cards/${id}`);
  assert.equal(read.body.card.stage, "merged");
  assert.equal((await patch(f, id, token, { stage: "initiated" })).status, 200);

  // With no card left there the same definition is accepted — including a stage
  // with no next stage, because flexible mode never asks how a card leaves.
  const accepted = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: flexible.body.version,
      stages: withoutMerged(flexible.body.workflow).map((s) =>
        s.key === "initiated" ? { ...s, allowed_next: [] } : s,
      ),
    },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const straight = await patch(f, id, token, { stage: "deployed" });
  assert.equal(straight.status, 200, JSON.stringify(straight.body));
  assert.equal(straight.body.card.stage, "deployed");
});

test("a flexible status-only edit keeps the requested status instead of substituting another", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const initial = (await f.call("/api/workflow")).body.workflow;
  const { token } = await f.addActor("flexible-status");

  // The only stage carrying "blocked" is deprecated, and flexible mode treats a
  // deprecated stage as an ordinary choice. A card born on that status must
  // land on it rather than on whatever stage a fallback happens to find.
  const deprecatedHalt = initial.stages.map((s) =>
    s.key === "blocked" ? { ...s, deprecated: true } : s,
  );
  const flexible = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: initial.version,
      mode: "flexible",
      stages: deprecatedHalt,
    },
  });
  assert.equal(flexible.status, 200, JSON.stringify(flexible.body));

  const created = await createWork(
    f,
    "workflow/flexible-status",
    {
      body: "recorded result",
      status: "blocked",
      blocker: "waiting on hardware",
    },
    token,
  );
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.card.id;
  assert.equal(created.body.card.status, "blocked");
  assert.equal(created.body.card.stage, "blocked");

  // The same status sent alone through the legacy coarse field used to skip the
  // deprecated stage and store another status with it.
  assert.equal((await patch(f, id, token, { stage: "working" })).status, 200);
  const blocked = await patch(f, id, token, {
    status: "blocked",
    blocker: "waiting on hardware",
  });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.card.status, "blocked");
  assert.equal(blocked.body.card.stage, "blocked");

  // With no stage carrying that status at all, the edit is refused with the
  // reason and the card is left exactly where it was.
  assert.equal((await patch(f, id, token, { stage: "working" })).status, 200);
  const noHalt = flexible.body.workflow.stages
    .filter((s) => s.status !== "blocked")
    .map((s) => ({
      ...s,
      allowed_next: s.allowed_next.filter((key) => key !== "blocked"),
    }));
  const withoutHalt = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: flexible.body.version, stages: noHalt },
  });
  assert.equal(withoutHalt.status, 200, JSON.stringify(withoutHalt.body));

  const refused = await patch(f, id, token, { status: "blocked" });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error.code, "status_stage_unavailable");
  const after = await f.call(`/api/cards/${id}`);
  assert.equal(after.body.card.stage, "working");
  assert.equal(after.body.card.status, "in_progress");

  // Creation reports the same gap instead of storing a card that claims a
  // status it does not carry.
  const unborn = await createWork(
    f,
    "workflow/flexible-status-unborn",
    { body: "recorded result", status: "blocked", blocker: "waiting" },
    token,
  );
  assert.equal(unborn.status, 409, JSON.stringify(unborn.body));
  assert.equal(unborn.body.error.code, "status_stage_unavailable");

  // A definition may leave the canonical stage carrying another status. The
  // canonical key then only matches by name, so it must not win: the card has
  // to land on a stage that truly carries the requested status, not store the
  // canonical stage's different one.
  const current = (await f.call("/api/workflow")).body.workflow;
  const shifted = current.stages.map((s) =>
    s.key === "working" ? { ...s, status: "planned" } : s,
  );
  const shiftedPut = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: current.version, stages: shifted },
  });
  assert.equal(shiftedPut.status, 200, JSON.stringify(shiftedPut.body));

  assert.equal((await patch(f, id, token, { stage: "initiated" })).status, 200);
  const carried = await patch(f, id, token, { status: "in_progress" });
  assert.equal(carried.status, 200, JSON.stringify(carried.body));
  assert.equal(carried.body.card.status, "in_progress");
  assert.equal(carried.body.card.stage, "claimed");
});

test("only the human owner switches mode and a flexible definition needs no fuse stage", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const version = (await f.call("/api/workflow")).body.workflow.version;
  const { token } = await f.addActor("mode-editor");

  const denied = await f.call("/api/workflow", {
    token,
    method: "PUT",
    body: { expected_version: version, mode: "flexible" },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "admin_required");

  const bogus = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: version, mode: "anything" },
  });
  assert.equal(bogus.status, 400);
  assert.equal(bogus.body.error.code, "invalid_workflow");

  // A flexible board never fuses, so a definition may drop the halted stage.
  const noHalt = (await f.call("/api/workflow")).body.workflow.stages
    .filter((stage) => stage.category !== "halted")
    .map((stage) => ({
      ...stage,
      allowed_next: stage.allowed_next.filter((key) => key !== "blocked"),
    }));
  const flexible = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: version, mode: "flexible", stages: noHalt },
  });
  assert.equal(flexible.status, 200, JSON.stringify(flexible.body));
  assert.equal(flexible.body.workflow.mode, "flexible");

  // The same definition cannot be enforced, so strict mode refuses it.
  const strict = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: flexible.body.version, mode: "strict" },
  });
  assert.equal(strict.status, 400);
  assert.equal(strict.body.error.code, "invalid_workflow");

  // mode is board-wide: a project override may not carry it.
  const perProject = await f.call("/api/workflow", {
    method: "PUT",
    body: {
      expected_version: flexible.body.version,
      project: "acceptance",
      mode: "flexible",
    },
  });
  assert.equal(perProject.status, 400);
  assert.equal(perProject.body.error.code, "invalid_workflow");

  const reset = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: flexible.body.version, reset: true },
  });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal(reset.body.workflow.mode, "strict");
});

test("the default definition buys five round-trips and gates deployment only", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const workflow = (await f.call("/api/workflow")).body.workflow;
  assert.equal(
    workflow.max_rounds,
    5,
    "the default budget is five round-trips",
  );
  const index = new Map(workflow.stages.map((stage) => [stage.key, stage]));
  assert.equal(index.get("changes_requested").counts_round, true);
  assert.equal(
    index.get("merged").human_gate,
    false,
    "recording a merge is the agent's own work",
  );
  assert.equal(
    index.get("deployed").human_gate,
    true,
    "going live still waits for the owner",
  );
});

test("a budget of five allows five complete round-trips and fuses only the sixth", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await createWork(f, "workflow/five-round-trips");
  const id = created.body.card.id;
  assert.equal(created.body.card.max_rounds, 5);
  assert.equal(created.body.card.rounds_remaining, 5);
  for (const stage of ["claimed", "working", "in_review"])
    assert.equal((await patch(f, id, ADMIN, { stage })).status, 200);

  for (let trip = 1; trip <= 5; trip += 1) {
    const back = await patch(f, id, ADMIN, { stage: "changes_requested" });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(
      back.body.card.stage,
      "changes_requested",
      `round-trip ${trip} of five must still travel`,
    );
    assert.equal(back.body.card.round, trip + 1);
    assert.equal(back.body.card.rounds_remaining, 5 - trip);
    assert.equal(back.body.transition.fused, undefined);
    assert.equal(
      (await patch(f, id, ADMIN, { stage: "in_review" })).status,
      200,
    );
  }

  // The sixth return is one past a budget of five. This is the boundary HAL
  // counts too: `round - 1` spent, and a move landing on round N+2 is the first
  // one over budget, so the board fuses exactly where HAL says it will.
  const fused = await patch(f, id, ADMIN, { stage: "changes_requested" });
  assert.equal(fused.status, 200, JSON.stringify(fused.body));
  assert.equal(fused.body.card.stage, "blocked");
  assert.equal(fused.body.card.round, 5 + 2);
  assert.equal(fused.body.transition.fused, true);
  assert.match(
    fused.body.transition.reason,
    /round-trip 6 exceeded max_rounds 5/,
  );
});

test("a LAN board in flexible mode lets its shared identity keep the definition true", async (t) => {
  // Key mode keeps the owner gate whatever the workflow mode is.
  const keyed = await fixture();
  t.after(() => keyed.close());
  const keyAgent = await keyed.addActor("key-mode-agent");
  const keyRefused = await keyed.call("/api/workflow", {
    token: keyAgent.token,
    method: "PUT",
    body: { expected_version: await versionNow(keyed), max_rounds: 6 },
  });
  assert.equal(keyRefused.status, 403);
  assert.equal(keyRefused.body.error.code, "admin_required");

  // A LAN board in strict mode is still owner-only: the mode is the line.
  const lan = await fixture({ accessMode: "lan" });
  t.after(() => lan.close());
  const strictVersion = await versionNow(lan);
  const strictRefused = await lan.call("/api/workflow", {
    token: "",
    method: "PUT",
    body: { expected_version: strictVersion, max_rounds: 6 },
  });
  assert.equal(strictRefused.status, 403, JSON.stringify(strictRefused.body));
  assert.equal(strictRefused.body.error.code, "admin_required");

  // The owner opens flexible mode; from then on the shared identity may edit.
  const flexible = await lan.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: strictVersion, mode: "flexible" },
  });
  assert.equal(flexible.status, 200, JSON.stringify(flexible.body));

  const stages = flexible.body.workflow.stages.map((stage) =>
    stage.key === "in_review"
      ? { ...stage, label: "等评审中", human_gate: true }
      : stage,
  );
  const edited = await lan.call("/api/workflow", {
    token: "",
    method: "PUT",
    body: {
      expected_version: flexible.body.version,
      max_rounds: 6,
      stages,
    },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));

  const after = (await lan.call("/api/workflow")).body.workflow;
  assert.equal(after.max_rounds, 6);
  const index = new Map(after.stages.map((stage) => [stage.key, stage]));
  assert.equal(index.get("in_review").label, "等评审中");
  assert.equal(index.get("in_review").human_gate, true);

  // Tightening is allowed, loosening is not: once the shared identity puts the
  // board back into strict mode, only the owner can edit again.
  const tightened = await lan.call("/api/workflow", {
    token: "",
    method: "PUT",
    body: { expected_version: edited.body.version, mode: "strict" },
  });
  assert.equal(tightened.status, 200, JSON.stringify(tightened.body));
  const relocked = await lan.call("/api/workflow", {
    token: "",
    method: "PUT",
    body: { expected_version: tightened.body.version, mode: "flexible" },
  });
  assert.equal(relocked.status, 403);
  assert.equal(relocked.body.error.code, "admin_required");
});
