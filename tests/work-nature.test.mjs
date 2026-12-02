import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fixture, root } from "./helpers.mjs";
import { DEFAULT_WORK_NATURE, WORK_NATURE_KEYS } from "../shared/contract.mjs";

// The LAN guide is what agents copy, so its examples are executed rather than
// proof-read: a fenced json block that the guide presents must be a payload the
// endpoint named beside it actually accepts.
const guideBlocks = () => {
  const guide = readFileSync(
    path.join(root, "public", "AGENT_INSTRUCTIONS.md"),
    "utf8",
  );
  const section = (guide.split("## 工作性质（work_nature）")[1] || "").split(
    "\n## ",
  )[0];
  // The guide is checked out with CRLF on Windows, so the fence must accept
  // "\r\n". Without it this proof-read silently finds zero examples and stops
  // guarding the documentation it exists to guard.
  return [...section.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) =>
    JSON.parse(m[1]),
  );
};

const LABELS = {
  development: "开发",
  config: "配置",
  inspection: "巡检",
  maintenance: "维护",
  hotfix: "热修",
};

const create = async (f, key, extra = {}) =>
  f.call("/api/cards", { method: "POST", body: await f.work(key, extra) });

test("every work nature is writable and reads back with its label", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  assert.deepEqual(WORK_NATURE_KEYS, [
    "development",
    "config",
    "inspection",
    "maintenance",
    "hotfix",
  ]);
  for (const key of WORK_NATURE_KEYS) {
    const created = await create(f, `nature/${key}`, { work_nature: key });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.card.work_nature, key);
    assert.equal(created.body.card.work_nature_label, LABELS[key]);
    const read = await f.call(`/api/cards/${created.body.card.id}`);
    assert.equal(read.body.card.work_nature, key);
    assert.equal(read.body.card.work_nature_label, LABELS[key]);
  }
  // The Chinese label is the same choice as its key, and the stored document
  // keeps one spelling so the two cannot drift apart.
  const labelled = await create(f, "nature/labels", {
    work_nature: "维护",
  });
  assert.equal(labelled.status, 200);
  assert.equal(labelled.body.card.work_nature, "maintenance");
  assert.equal(labelled.body.card.work_nature_label, "维护");
  const traded = await f.call(`/api/cards/${labelled.body.card.id}`, {
    method: "PATCH",
    body: {
      expected_revision: labelled.body.card.revision,
      changes: { work_nature: "hotfix" },
    },
  });
  assert.equal(traded.status, 200);
  assert.equal(traded.body.card.work_nature, "hotfix");
});

test("the directory filters by work nature, not by the title prefix", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  // The maintenance card deliberately has no 【维护】 prefix, and the prefixed
  // card is development work: the filter must follow the field alone.
  const silent = await create(f, "nature/silent", {
    title: "清理临时目录",
    work_nature: "maintenance",
  });
  const prefixed = await create(f, "nature/prefixed", {
    title: "【维护】历史前缀写法",
  });
  assert.equal(silent.status, 200);
  assert.equal(prefixed.status, 200);

  const maintenance = await f.call("/api/cards?work_nature=maintenance");
  assert.equal(maintenance.status, 200);
  assert.deepEqual(
    maintenance.body.cards.map((c) => c.id),
    [silent.body.card.id],
  );
  assert.equal(maintenance.body.cards[0].work_nature_label, "维护");

  const development = await f.call("/api/cards?work_nature=development");
  assert.ok(development.body.cards.some((c) => c.id === prefixed.body.card.id));
  assert.ok(!development.body.cards.some((c) => c.id === silent.body.card.id));

  // The same filter works from its Chinese label, and the page and the full
  // snapshot agree about it.
  const byLabel = await f.call("/api/cards?work_nature=维护");
  assert.deepEqual(
    byLabel.body.cards.map((c) => c.id),
    [silent.body.card.id],
  );
  const snapshot = await f.call("/api/board");
  const fromSnapshot = snapshot.body.cards.find(
    (c) => c.id === silent.body.card.id,
  );
  assert.equal(fromSnapshot.work_nature, "maintenance");
  assert.equal(fromSnapshot.work_nature_label, "维护");

  // A value the board cannot answer is refused, not silently treated as "all".
  const typo = await f.call("/api/cards?work_nature=maintanance");
  assert.equal(typo.status, 400);
  assert.equal(typo.body.error.code, "invalid_work_nature");
});

test("omitted and pre-existing cards read as development without a backfill", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const plain = await create(f, "nature/omitted");
  assert.equal(plain.status, 200);
  assert.equal(plain.body.card.work_nature, DEFAULT_WORK_NATURE);
  assert.equal(plain.body.card.work_nature_label, "开发");

  // A card stored before the field existed: drop it from the document and read
  // again. Reading must still answer, and an ordinary edit of another field
  // must not write the default in behind the caller.
  const stored = f.store.get(plain.body.card.id);
  delete stored.work_nature;
  f.store.save("card", stored);
  const legacy = await f.call(`/api/cards/${plain.body.card.id}`);
  assert.equal(legacy.body.card.work_nature, "development");
  const edited = await f.call(`/api/cards/${plain.body.card.id}`, {
    method: "PATCH",
    body: {
      expected_revision: legacy.body.card.revision,
      changes: { next_step: "继续处理" },
    },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.card.work_nature, "development");
  assert.equal(
    Object.hasOwn(f.store.get(plain.body.card.id), "work_nature"),
    false,
  );
  const legacyHit = await f.call("/api/cards?work_nature=development");
  assert.ok(legacyHit.body.cards.some((c) => c.id === plain.body.card.id));

  // An unknown value is reported, not silently stored.
  const wrong = await create(f, "nature/wrong", { work_nature: "开发中" });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error.code, "invalid_work_nature");
});

test("an older client that never sends the field keeps working", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const card = await create(f, "nature/older-client", {
    work_nature: "inspection",
  });
  assert.equal(card.status, 200);
  // A client that only knows the old fields patches the body and must not reset
  // the nature to its default.
  const patched = await f.call(`/api/cards/${card.body.card.id}`, {
    method: "PATCH",
    body: {
      expected_revision: card.body.card.revision,
      changes: { body: "巡检记录：端口正常。" },
    },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.card.work_nature, "inspection");
  // And a create without the field is still a valid card, not an error.
  const omitted = await create(f, "nature/no-field");
  assert.equal(omitted.status, 200);
  assert.equal(omitted.body.card.work_nature, "development");
});

test("create takes work_nature at the top level, update takes it under changes", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  // The two endpoints carry the field differently. Nesting it on create is the
  // mistake the LAN guide used to teach, and it must fail loudly rather than
  // create a card that silently lost its nature.
  const nested = await f.call("/api/cards", {
    method: "POST",
    body: await f.work("nature/nested", {
      changes: { work_nature: "maintenance" },
    }),
  });
  assert.equal(nested.status, 400);
  assert.equal(nested.body.error.code, "unknown_field");

  const created = await f.call("/api/cards", {
    method: "POST",
    body: await f.work("nature/top-level", { work_nature: "maintenance" }),
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.card.work_nature, "maintenance");

  // The update endpoint is the mirror image: the field belongs inside changes.
  const flat = await f.call(`/api/cards/${created.body.card.id}`, {
    method: "PATCH",
    body: {
      expected_revision: created.body.card.revision,
      work_nature: "hotfix",
    },
  });
  assert.equal(flat.status, 400);
  assert.equal(flat.body.error.code, "unknown_field");
});

test("the LAN guide's own examples are accepted by the endpoints they name", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const blocks = guideBlocks();
  assert.equal(blocks.length, 2, "the guide shows one create and one update");

  // Create: the documented payload, with only the topic placeholder filled in
  // with a real topic of the same project.
  const topic = await f.call("/api/cards", {
    method: "POST",
    body: {
      kind: "topic",
      work_key: "topic/hashi/guide-example",
      project: "Hashi",
      title: "Hashi 指南示例主题",
    },
  });
  assert.equal(topic.status, 200, JSON.stringify(topic.body));
  const createBody = { ...blocks[0], topic_id: topic.body.card.id };
  const created = await f.call("/api/cards", {
    method: "POST",
    body: createBody,
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.card.work_nature, "maintenance");
  assert.equal(created.body.card.work_nature_label, "维护");

  // Update: the documented patch payload, with the revision actually read.
  const patched = await f.call(`/api/cards/${created.body.card.id}`, {
    method: "PATCH",
    body: { ...blocks[1], expected_revision: created.body.card.revision },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.card.work_nature, "hotfix");
  assert.equal(patched.body.card.work_nature_label, "热修");
});

test("the label changes no stage, gate, round budget or comment behaviour", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const card = await create(f, "nature/unchanged", {
    work_nature: "maintenance",
  });
  const id = card.body.card.id;
  assert.equal(card.body.card.stage, "initiated");
  assert.equal(card.body.card.round, 1);
  assert.equal(card.body.card.max_rounds, 5);

  // The ordinary stage graph still decides the move.
  const moved = await f.call(`/api/cards/${id}`, {
    method: "PATCH",
    body: {
      expected_revision: card.body.card.revision,
      changes: { stage: "claimed" },
    },
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.card.stage, "claimed");
  assert.equal(moved.body.card.round, 1);
  assert.equal(moved.body.card.work_nature, "maintenance");
  const refused = await f.call(`/api/cards/${id}`, {
    method: "PATCH",
    body: {
      expected_revision: moved.body.card.revision,
      changes: { stage: "merged" },
    },
  });
  assert.equal(refused.status, 409);

  // Comments and the blocked/done content rules are untouched.
  const comment = await f.call(`/api/cards/${id}/comments`, {
    method: "POST",
    body: { body: "更新者：kqs@HASHI4｜时间：2026-12-02T13:00:00+11:00" },
  });
  assert.equal(comment.status, 200);
  const blocked = await f.call(`/api/cards/${id}`, {
    method: "PATCH",
    body: {
      expected_revision: (await f.call(`/api/cards/${id}`)).body.card.revision,
      changes: { status: "blocked" },
    },
  });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.body.error.code, "blocker_required");

  // The public guide documents the field and its values.
  const guide = await f.call("/api/guide");
  assert.equal(guide.body.work_nature.default, "development");
  assert.deepEqual(
    guide.body.work_nature.values.map((v) => v.key),
    WORK_NATURE_KEYS,
  );
  assert.ok(guide.body.content_fields.includes("work_nature"));
});
