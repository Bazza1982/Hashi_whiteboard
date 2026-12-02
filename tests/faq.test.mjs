import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.mjs";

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
