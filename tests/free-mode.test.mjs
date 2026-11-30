import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { fixture, ADMIN, root } from "./helpers.mjs";

const patch = async (f, id, token, changes) => {
  const read = await f.call(`/api/cards/${id}`, { token });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  return f.call(`/api/cards/${id}`, {
    token,
    method: "PATCH",
    key: randomUUID(),
    body: { expected_revision: read.body.card.revision, changes },
  });
};

const putWorkflow = (f, token, body) =>
  f.call("/api/workflow", { token, method: "PUT", key: randomUUID(), body });

test("free mode lets a keyless LAN client change the round budget", async (t) => {
  const f = await fixture({ accessMode: "free" });
  t.after(() => f.close());

  const guide = await f.call("/api/guide", { token: null });
  assert.equal(guide.body.access.mode, "free");
  assert.equal(guide.body.access.free, true);
  assert.equal(guide.body.access.shared_edit, true);

  const current = await f.call("/api/workflow", { token: null });
  assert.equal(current.status, 200);

  const saved = await putWorkflow(f, null, {
    expected_version: current.body.workflow.version,
    max_rounds: 7,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const reread = await f.call("/api/workflow", { token: null });
  assert.equal(reread.body.workflow.max_rounds, 7);
});

test("free mode serves a client outside allowed_subnets, as a tunnel peer would", async (t) => {
  const lan = await fixture({
    accessMode: "lan",
    allowedSubnets: ["10.0.0.0/8"],
  });
  t.after(() => lan.close());
  const denied = await lan.call("/api/board", { token: null });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "network_denied");

  const free = await fixture({
    accessMode: "free",
    allowedSubnets: ["10.0.0.0/8"],
  });
  t.after(() => free.close());
  const allowed = await free.call("/api/board", { token: null });
  assert.equal(allowed.status, 200);
});

test("free mode can turn a human gate off, and the gate is a real rule until then", async (t) => {
  const f = await fixture({ accessMode: "free" });
  t.after(() => f.close());

  const current = await f.call("/api/workflow", { token: null });
  const stages = current.body.workflow.stages.map((stage) => ({ ...stage }));
  const gate = (on) =>
    stages.map((stage) =>
      stage.key === "merged" ? { ...stage, human_gate: on } : stage,
    );

  const gated = await putWorkflow(f, null, {
    expected_version: current.body.workflow.version,
    stages: gate(true),
  });
  assert.equal(gated.status, 200, JSON.stringify(gated.body));

  const agent = await f.call("/api/actors", {
    token: null,
    method: "POST",
    key: randomUUID(),
    body: { name: `free-gate-agent-${randomUUID().slice(0, 8)}` },
  });
  assert.equal(agent.status, 200, JSON.stringify(agent.body));
  const agentToken = agent.body.token;

  const created = await f.call("/api/cards", {
    token: null,
    method: "POST",
    key: randomUUID(),
    body: await f.work("free/gate-check", { body: "gate check" }),
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.card.id;
  for (const stage of ["claimed", "working", "in_review", "approved"])
    assert.equal(
      (await patch(f, id, agentToken, { stage })).status,
      200,
      stage,
    );

  const blocked = await patch(f, id, agentToken, { stage: "merged" });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, "human_gate_required");

  // The same keyless client that set the gate lifts it again.
  const ungated = await putWorkflow(f, null, {
    expected_version: gated.body.workflow.version,
    stages: gate(false),
  });
  assert.equal(ungated.status, 200, JSON.stringify(ungated.body));

  const merged = await patch(f, id, agentToken, { stage: "merged" });
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.equal(merged.body.card.stage, "merged");
});

test("free is a switch, not a broken latch: key mode on the same data refuses again", async (t) => {
  const directory = mkdtempSync(path.join(root, "artifacts", "test-free-"));
  const free = await fixture({ directory, accessMode: "free" });
  const current = await free.call("/api/workflow", { token: null });
  const saved = await putWorkflow(free, null, {
    expected_version: current.body.workflow.version,
    max_rounds: 9,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  await free.close();

  const key = await fixture({ directory, accessMode: "key" });
  t.after(() => key.close());

  const anonymousRead = await key.call("/api/workflow", { token: null });
  assert.equal(anonymousRead.status, 401);

  const ownerRead = await key.call("/api/workflow", { token: ADMIN });
  assert.equal(ownerRead.status, 200);
  assert.equal(ownerRead.body.workflow.max_rounds, 9);

  const anonymousWrite = await putWorkflow(key, null, {
    expected_version: ownerRead.body.workflow.version,
    max_rounds: 3,
  });
  assert.equal(anonymousWrite.status, 401);
});

test("lan mode keeps its owner-only definition rule", async (t) => {
  const strict = await fixture({ accessMode: "lan" });
  t.after(() => strict.close());
  const current = await strict.call("/api/workflow", { token: null });
  const refused = await putWorkflow(strict, null, {
    expected_version: current.body.workflow.version,
    max_rounds: 4,
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, "admin_required");

  // Loosening is one-way and stays so: the owner switches the board to
  // flexible, then the shared LAN identity may keep the definition true.
  const flexible = await fixture({ accessMode: "lan" });
  t.after(() => flexible.close());
  const switched = await putWorkflow(flexible, ADMIN, {
    expected_version: (await flexible.call("/api/workflow", { token: null }))
      .body.workflow.version,
    mode: "flexible",
  });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  const allowed = await putWorkflow(flexible, null, {
    expected_version: switched.body.workflow.version,
    max_rounds: 4,
  });
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
  assert.equal(allowed.body.workflow.max_rounds, 4);
});

test("max_rounds takes any positive integer and an unlimited budget", async (t) => {
  const f = await fixture({ accessMode: "free" });
  t.after(() => f.close());

  const zero = await putWorkflow(f, null, {
    expected_version: (await f.call("/api/workflow", { token: null })).body
      .workflow.version,
    max_rounds: 0,
  });
  assert.equal(zero.status, 400);
  assert.equal(zero.body.error.code, "invalid_max_rounds");

  const current = await f.call("/api/workflow", { token: null });
  const big = await putWorkflow(f, null, {
    expected_version: current.body.workflow.version,
    max_rounds: 500,
  });
  assert.equal(big.status, 200, JSON.stringify(big.body));
  assert.equal(big.body.workflow.max_rounds, 500);

  const unlimited = await putWorkflow(f, null, {
    expected_version: big.body.workflow.version,
    max_rounds: "unlimited",
  });
  assert.equal(unlimited.status, 200, JSON.stringify(unlimited.body));
  assert.equal(unlimited.body.workflow.max_rounds, "unlimited");

  const created = await f.call("/api/cards", {
    token: null,
    method: "POST",
    key: randomUUID(),
    body: await f.work("free/unlimited-rounds", { body: "no fuse" }),
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.card.id;
  assert.equal(created.body.card.max_rounds, null);
  assert.equal(created.body.card.max_rounds_unlimited, true);
  assert.equal(created.body.card.rounds_remaining, null);

  for (const stage of ["claimed", "working", "in_review"])
    assert.equal((await patch(f, id, null, { stage })).status, 200, stage);

  // Six complete round-trips: a numeric board would have fused long ago.
  for (let trip = 0; trip < 6; trip += 1) {
    const back = await patch(f, id, null, { stage: "changes_requested" });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(back.body.card.stage, "changes_requested");
    const forward = await patch(f, id, null, { stage: "in_review" });
    assert.equal(forward.status, 200, JSON.stringify(forward.body));
    assert.equal(forward.body.card.stage, "in_review");
  }
  const final = await f.call(`/api/cards/${id}`, { token: null });
  assert.equal(final.body.card.round, 7);
  assert.equal(final.body.card.max_rounds_unlimited, true);
  assert.equal(final.body.card.blocker || "", "");
});

test("a budget is read whole: decimals and exponents are refused, not truncated", async (t) => {
  const f = await fixture({ accessMode: "free" });
  t.after(() => f.close());

  // The board definition goes through the same parser, so a typo must not be
  // turned into a smaller number there either.
  for (const bad of ["500.5", "1e3", "7abc", "3,5"]) {
    const current = await f.call("/api/workflow", { token: null });
    const refused = await putWorkflow(f, null, {
      expected_version: current.body.workflow.version,
      max_rounds: bad,
    });
    assert.equal(refused.status, 400, `workflow ${bad}`);
    assert.equal(refused.body.error.code, "invalid_max_rounds", bad);
  }
  const numeric = await f.call("/api/workflow", { token: null });
  const decimalNumber = await putWorkflow(f, null, {
    expected_version: numeric.body.workflow.version,
    max_rounds: 500.5,
  });
  assert.equal(decimalNumber.status, 400);
  assert.equal(decimalNumber.body.error.code, "invalid_max_rounds");

  const padded = await putWorkflow(f, null, {
    expected_version: numeric.body.workflow.version,
    max_rounds: " 42 ",
  });
  assert.equal(padded.status, 200, JSON.stringify(padded.body));
  assert.equal(padded.body.workflow.max_rounds, 42);

  const created = await f.call("/api/cards", {
    token: null,
    method: "POST",
    key: randomUUID(),
    body: await f.work("free/whole-budget", { body: "whole numbers only" }),
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.card.id;

  for (const bad of ["500.5", "1e3", "0", "-2", "unlimited rounds"]) {
    const refused = await patch(f, id, null, { max_rounds: bad });
    assert.equal(refused.status, 400, `card ${bad}`);
    assert.equal(refused.body.error.code, "invalid_max_rounds", bad);
    // A refused edit must leave the stored budget alone rather than saving the
    // number `parseInt` would have produced ("500.5" -> 500, "1e3" -> 1).
    const card = await f.call(`/api/cards/${id}`, { token: null });
    assert.equal(card.body.card.max_rounds_own, null, bad);
  }

  const whole = await patch(f, id, null, { max_rounds: "500" });
  assert.equal(whole.status, 200, JSON.stringify(whole.body));
  assert.equal(whole.body.card.max_rounds_own, 500);
  assert.equal(whole.body.card.max_rounds, 500);

  const unlimited = await patch(f, id, null, { max_rounds: " Unlimited " });
  assert.equal(unlimited.status, 200, JSON.stringify(unlimited.body));
  assert.equal(unlimited.body.card.max_rounds_own_unlimited, true);
  assert.equal(unlimited.body.card.max_rounds_unlimited, true);

  // Empty still means "inherit the board budget", not "no limit" and not zero.
  const inherited = await patch(f, id, null, { max_rounds: "" });
  assert.equal(inherited.status, 200, JSON.stringify(inherited.body));
  assert.equal(inherited.body.card.max_rounds_own, null);
  assert.equal(inherited.body.card.max_rounds_own_unlimited, false);
  assert.equal(inherited.body.card.max_rounds, 42);
});
