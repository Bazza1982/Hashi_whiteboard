import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { ADMIN, fixture, root } from "./helpers.mjs";

const run = promisify(execFile);

const notice = (fixtureCall, extra = {}) =>
  fixtureCall.call("/api/cards", {
    method: "POST",
    body: {
      kind: "note",
      title: "公共提醒",
      project: "general",
      body: "作者@test | 2026-12-02T00:00:00+11:00\n内容",
      announcement: true,
      ...extra,
    },
  });

test("notes written before the field keep the announcement bar exactly as it was", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  for (const title of ["规则一", "规则二", "规则三"])
    assert.equal((await notice(f, { title })).status, 200);

  const listed = (await f.call("/api/announcements")).body.announcements;
  assert.equal(listed.length, 3);
  // No stored classification reads as a plain announcement, not as a hole and
  // not as an FAQ entry.
  assert.deepEqual(
    [...new Set(listed.map((c) => c.announcement_kind))],
    ["announcement"],
  );
  const board = (await f.call("/api/board")).body;
  assert.equal(board.announcements.length, 3);
  assert.deepEqual(board.faqs, []);
  assert.equal((await f.call("/api/faqs")).body.total, 0);
});

test("FAQ entries live beside the announcements and never inside them", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const rule = (await notice(f, { title: "长期规则" })).body.card;
  const faq = (
    await notice(f, {
      title: "部署漏验",
      announcement_kind: "faq",
      body: "部署时报 runtime_integrity_failed，原因是先升级了函数却没重启 Core。\n处置：先 /hashideploy 准备，再 /reboot。",
    })
  ).body.card;
  assert.equal(faq.announcement_kind, "faq");
  assert.equal(faq.announcement_kind_label, "FAQ / 踩坑");
  assert.equal(rule.announcement_kind, "announcement");

  const announcements = (await f.call("/api/announcements")).body.announcements;
  assert.deepEqual(
    announcements.map((c) => c.id),
    [rule.id],
  );
  const faqs = (await f.call("/api/faqs")).body;
  assert.equal(faqs.total, 1);
  assert.equal(faqs.faqs[0].id, faq.id);

  const board = (await f.call("/api/board")).body;
  assert.deepEqual(
    board.announcements.map((c) => c.id),
    [rule.id],
  );
  assert.deepEqual(
    board.faqs.map((c) => c.id),
    [faq.id],
  );
});

test("search matches an error keyword in the body and is case-insensitive", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const first = (
    await notice(f, {
      title: "部署校验失败",
      announcement_kind: "faq",
      body: "runtime_integrity_failed：Core 与函数版本不一致。",
    })
  ).body.card;
  const second = (
    await notice(f, {
      title: "Workflow 持久化报错",
      announcement_kind: "faq",
      body: "persist_failed：磁盘已满。",
    })
  ).body.card;
  await notice(f, { title: "与关键词无关", announcement_kind: "faq" });

  const hits = (await f.call("/api/faqs?q=runtime_integrity_failed")).body;
  assert.deepEqual(
    hits.faqs.map((c) => c.id),
    [first.id],
  );
  const byTitle = (await f.call("/api/faqs?q=workflow")).body;
  assert.deepEqual(
    byTitle.faqs.map((c) => c.id),
    [second.id],
  );
  assert.equal((await f.call("/api/faqs?q=不存在的关键词")).body.total, 0);
  // An empty query returns the whole library, newest first.
  assert.equal((await f.call("/api/faqs?q=")).body.total, 3);
});

test("the Chinese label is accepted and the stored key is stable", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const created = await notice(f, {
    title: "中文标签",
    announcement_kind: "FAQ / 踩坑",
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.card.announcement_kind, "faq");
  assert.equal(
    (await f.call("/api/faqs")).body.faqs[0].announcement_kind,
    "faq",
  );
  const bad = await notice(f, { title: "错值", announcement_kind: "blog" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "invalid_announcement_kind");
});

test("only announcement notes carry a section; moving a card moves it between sections", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  // A plain note cannot smuggle itself into the FAQ section.
  const plain = (
    await f.call("/api/cards", {
      method: "POST",
      body: {
        kind: "note",
        title: "普通便签",
        project: "general",
        announcement: false,
        announcement_kind: "faq",
      },
    })
  ).body.card;
  assert.equal(plain.announcement, false);
  assert.equal(plain.announcement_kind, "announcement");
  assert.equal((await f.call("/api/faqs")).body.total, 0);

  const rule = (await notice(f, { title: "原本是公告" })).body.card;
  await f.call(`/api/cards/${rule.id}/comments`, {
    method: "POST",
    body: { body: "这条讨论必须跟着卡片走" },
  });
  const moved = await f.call(`/api/cards/${rule.id}`, {
    method: "PATCH",
    body: {
      expected_revision: rule.revision,
      changes: { announcement_kind: "faq" },
    },
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.card.id, rule.id);
  const reread = (await f.call(`/api/cards/${rule.id}`)).body.card;
  assert.deepEqual(
    reread.comments.map((c) => c.body),
    ["这条讨论必须跟着卡片走"],
  );
  assert.equal(
    (await f.call("/api/announcements")).body.announcements.length,
    0,
  );
  assert.deepEqual(
    (await f.call("/api/faqs")).body.faqs.map((c) => c.id),
    [rule.id],
  );
});

test("an archived FAQ leaves the library and comes back when restored", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const faq = (await notice(f, { title: "会归档", announcement_kind: "faq" }))
    .body.card;
  const archived = await f.call(`/api/cards/${faq.id}/archive`, {
    method: "POST",
    body: { expected_revision: faq.revision, archived: true },
  });
  assert.equal(archived.status, 200);
  assert.equal((await f.call("/api/faqs")).body.total, 0);
  const restored = await f.call(`/api/cards/${faq.id}/archive`, {
    method: "POST",
    body: { expected_revision: archived.body.card.revision, archived: false },
  });
  assert.equal(restored.status, 200);
  assert.equal((await f.call("/api/faqs")).body.total, 1);
});

test("the FAQ section is behind the same identity check as the board", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  await notice(f, { title: "需要身份", announcement_kind: "faq" });
  assert.equal((await f.call("/api/faqs", { token: "" })).status, 401);
  assert.equal(
    (
      await f.call("/api/faqs", {
        token: await f.addActor("reader").then((a) => a.token),
      })
    ).status,
    200,
  );
});

test("a card that leaves the bar drops its section, so an old client republishes it to the bar", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const faq = (
    await notice(f, { title: "会下架的 FAQ", announcement_kind: "faq" })
  ).body.card;
  assert.equal(faq.announcement_kind, "faq");
  assert.equal((await f.call("/api/faqs")).body.total, 1);

  // Take it off the bar. The stored section must go with it, not just be
  // hidden from the read projection.
  const off = await f.call(`/api/cards/${faq.id}`, {
    method: "PATCH",
    body: { expected_revision: faq.revision, changes: { announcement: false } },
  });
  assert.equal(off.status, 200);
  assert.equal((await f.call("/api/faqs")).body.total, 0);

  // An old client knows nothing about sections: it republishes by sending only
  // announcement:true. The entry has to land in the bar, not back in the FAQ
  // library it was just removed from.
  const fresh = (await f.call(`/api/cards/${faq.id}`)).body.card;
  const back = await f.call(`/api/cards/${faq.id}`, {
    method: "PATCH",
    body: {
      expected_revision: fresh.revision,
      changes: { announcement: true },
    },
  });
  assert.equal(back.status, 200);
  assert.equal(back.body.card.announcement_kind, "announcement");
  assert.deepEqual(
    (await f.call("/api/announcements")).body.announcements.map((c) => c.id),
    [faq.id],
  );
  assert.equal((await f.call("/api/faqs")).body.total, 0);
});

test("the migration imports the work cards of the transitional topic and never copies them twice", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const topic = (
    await f.call("/api/cards", {
      method: "POST",
      body: {
        kind: "topic",
        work_key: "topic/whiteboard/faq-lessons-learned",
        title: "过渡 FAQ 专题",
        project: "general",
      },
    })
  ).body.card;
  // The real first batch is four work cards, not notes: the migration has to
  // carry their content over while leaving the cards themselves alone.
  const works = [];
  for (const [i, keyword] of [
    ["runtime_integrity_failed", "部署漏验"],
    ["persist_failed", "凭据硬链接"],
  ].entries()) {
    works.push(
      (
        await f.call("/api/cards", {
          method: "POST",
          body: {
            kind: "work",
            work_key: `hashi/faq/first-batch-${i}`,
            title: `[FAQ] ${keyword[1]}`,
            project: "general",
            topic_id: topic.id,
            body: `报错 ${keyword[0]}：${keyword[1]}的真实处置。`,
          },
        })
      ).body.card,
    );
  }

  const script = path.join(root, "scripts", "migrate-faq-topic.mjs");
  const env = {
    ...process.env,
    WHITEBOARD_URL: f.url,
    WHITEBOARD_API_KEY: ADMIN,
  };
  const dry = await run(process.execPath, [script, `--topic=${topic.id}`], {
    env,
  });
  assert.match(dry.stdout, /2 card\(s\) to import/);
  assert.equal((await f.call("/api/faqs")).body.total, 0);

  const first = await run(
    process.execPath,
    [script, `--topic=${topic.id}`, "--apply"],
    { env },
  );
  assert.match(first.stdout, /imported/);

  const faqs = (await f.call("/api/faqs")).body.faqs;
  assert.equal(faqs.length, 2);
  // Content search comes from the imported body, and the provenance names the
  // card it came from.
  assert.equal(
    (await f.call("/api/faqs?q=runtime_integrity_failed")).body.total,
    1,
  );
  for (const w of works)
    assert.ok(faqs.some((x) => String(x.body).includes(w.id)));

  // The work cards are untouched: same kind, same revision, same place.
  const board = (await f.call("/api/board")).body;
  for (const w of works) {
    const now = board.cards.find((c) => c.id === w.id);
    assert.equal(now.kind, "work");
    assert.equal(now.revision, w.revision);
    assert.ok(
      board.edges.some(
        (e) =>
          e.relation === "contains" &&
          e.source === topic.id &&
          e.target === w.id,
      ),
    );
  }

  // A second run recognises its own work instead of importing copies.
  await run(process.execPath, [script, `--topic=${topic.id}`, "--apply"], {
    env,
  });
  assert.equal((await f.call("/api/faqs")).body.total, 2);
});

// Round 2 P1: the mapping from a work card to the entry imported from it must
// not depend on things a reader can change. Archiving the entry takes it out of
// the live library, and the body is editable, so neither can be the source of
// truth; the note stores the source id instead.
const seedImport = async (f) => {
  const topic = (
    await f.call("/api/cards", {
      method: "POST",
      body: {
        kind: "topic",
        work_key: "topic/whiteboard/faq-lessons-learned",
        title: "过渡 FAQ 专题",
        project: "general",
      },
    })
  ).body.card;
  const work = (
    await f.call("/api/cards", {
      method: "POST",
      body: {
        kind: "work",
        work_key: "hashi/faq/repro-one",
        title: "[FAQ] 部署漏验",
        project: "general",
        topic_id: topic.id,
        body: "报错 runtime_integrity_failed：先升级了函数却没重启 Core。",
      },
    })
  ).body.card;
  const script = path.join(root, "scripts", "migrate-faq-topic.mjs");
  const env = {
    ...process.env,
    WHITEBOARD_URL: f.url,
    WHITEBOARD_API_KEY: ADMIN,
  };
  const migrate = () =>
    run(process.execPath, [script, `--topic=${topic.id}`, "--apply"], { env });
  await migrate();
  const [entry] = (await f.call("/api/faqs")).body.faqs;
  assert.ok(entry, "the first run imports the work card");
  assert.equal(entry.faq_source_id, work.id);
  return { work, entry, migrate };
};

const importedNotes = async (f, workId) =>
  (await f.call("/api/board?archived=true")).body.cards.filter(
    (c) => c.kind === "note" && c.faq_source_id === workId,
  );

test("an archived import stays archived on a re-run and restoring it leaves one entry", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const { work, entry, migrate } = await seedImport(f);

  const archived = await f.call(`/api/cards/${entry.id}/archive`, {
    method: "POST",
    body: { expected_revision: entry.revision, archived: true },
  });
  assert.equal(archived.status, 200);
  assert.equal((await f.call("/api/faqs")).body.total, 0);

  // Re-running the migration must not resurrect the entry the team archived.
  await migrate();
  assert.equal((await f.call("/api/faqs")).body.total, 0);
  const notes = await importedNotes(f, work.id);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].id, entry.id);
  assert.ok(notes[0].archived_at);

  // Restoring it leaves exactly one entry, the same one.
  const reread = (await f.call(`/api/cards/${entry.id}`)).body.card;
  await f.call(`/api/cards/${entry.id}/archive`, {
    method: "POST",
    body: { expected_revision: reread.revision, archived: false },
  });
  assert.deepEqual(
    (await f.call("/api/faqs")).body.faqs.map((c) => c.id),
    [entry.id],
  );
});

test("a re-run keeps the import's identity and edited body after the marker is gone", async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const { work, entry, migrate } = await seedImport(f);

  // A human rewrite drops the provenance line: that is their edit to keep.
  const edited = "改写后的正文：这套流程现在只保留处置步骤，不再贴原文出处。";
  const patched = await f.call(`/api/cards/${entry.id}`, {
    method: "PATCH",
    body: { expected_revision: entry.revision, changes: { body: edited } },
  });
  assert.equal(patched.status, 200);

  await migrate();
  const faqs = (await f.call("/api/faqs")).body.faqs;
  assert.equal(faqs.length, 1);
  assert.equal(faqs[0].id, entry.id);
  assert.equal(faqs[0].body, edited);
  assert.equal((await importedNotes(f, work.id)).length, 1);
});
