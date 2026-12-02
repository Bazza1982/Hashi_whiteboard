import { chromium, expect } from "@playwright/test";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fixture, root } from "./helpers.mjs";

const executablePath =
  process.env.WHITEBOARD_CHROME ||
  [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].find(existsSync);

const f = await fixture({ accessMode: "lan" });
let browser;
try {
  const note = (extra) =>
    f.call("/api/cards", {
      method: "POST",
      body: {
        kind: "note",
        project: "Operations",
        body: "作者@test | 2026-12-02T10:00:00+11:00\n内容",
        ...extra,
      },
    });
  await note({ title: "公共规则", announcement: true });
  await note({
    title: "部署漏验",
    announcement: true,
    announcement_kind: "faq",
    body: "部署上报 runtime_integrity_failed：先升级了函数没重启 Core。",
  });
  await note({
    title: "磁盘写满",
    announcement: true,
    announcement_kind: "faq",
    body: "persist_failed：清理旧归档后恢复。",
  });

  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-proxy-server"],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(f.url);
  const bar = page.getByRole("region", { name: "公告栏" });
  await expect(bar).toBeVisible();
  // The announcements tab is the default and still holds only the notice.
  await expect(
    bar.getByRole("button", { name: "查看公告：公共规则", exact: true }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "查看 FAQ：部署漏验", exact: true }),
  ).toHaveCount(0);

  await bar.getByRole("tab", { name: /FAQ \/ 踩坑库/ }).click();
  await expect(
    bar.getByRole("button", { name: "查看 FAQ：部署漏验", exact: true }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "查看公告：公共规则", exact: true }),
  ).toHaveCount(0);

  // Keyword search is immediate and matches the body, not just the title.
  const search = bar.getByLabel("搜索 FAQ / 踩坑库", { exact: true });
  await search.fill("runtime_integrity_failed");
  await expect(
    bar.getByRole("button", { name: "查看 FAQ：部署漏验", exact: true }),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "查看 FAQ：磁盘写满", exact: true }),
  ).toHaveCount(0);
  await search.fill("no-such-keyword");
  await expect(bar.getByText(/没有匹配/)).toBeVisible();
  await search.fill("");

  // Adding an entry from the FAQ tab lands in the FAQ section, not the notices.
  await bar.getByRole("button", { name: "＋ 新增 FAQ", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增 FAQ / 踩坑条目" });
  await dialog.getByLabel("标题", { exact: true }).fill("Telegram 空循环误报");
  await dialog
    .getByLabel("内容", { exact: true })
    .fill("现象：每个 worker 每 60 秒报一次空循环。原因：判据看单次扫描耗时。");
  await dialog
    .getByRole("button", { name: "存进 FAQ / 踩坑库", exact: true })
    .click();
  await expect(
    bar.getByRole("button", {
      name: "查看 FAQ：Telegram 空循环误报",
      exact: true,
    }),
  ).toBeVisible();
  const cards = (await f.call("/api/board")).body.cards;
  const created = cards.find((c) => c.title === "Telegram 空循环误报");
  expect(created.announcement).toBe(true);
  expect(created.announcement_kind).toBe("faq");
  expect(
    cards.filter((c) => c.announcement_kind === "announcement"),
  ).toHaveLength(1);

  const directory = path.join(root, "artifacts", "faq-section-20261202");
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: path.join(directory, "desktop-faq.png") });
  await bar.getByRole("tab", { name: /^公告/ }).click();
  await expect(
    bar.getByRole("button", { name: "查看公告：公共规则", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: path.join(directory, "desktop-notices.png") });

  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  mobile.on("pageerror", (error) => errors.push(error.message));
  await mobile.goto(f.url);
  const mobileBar = mobile.getByRole("region", { name: "公告栏" });
  await mobileBar.getByRole("tab", { name: /FAQ \/ 踩坑库/ }).click();
  await mobileBar
    .getByLabel("搜索 FAQ / 踩坑库", { exact: true })
    .fill("persist_failed");
  await expect(
    mobileBar.getByRole("button", { name: "查看 FAQ：磁盘写满", exact: true }),
  ).toBeVisible();
  expect(
    await mobile.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const box = await mobileBar
    .getByRole("button", { name: "查看 FAQ：磁盘写满", exact: true })
    .boundingBox();
  expect(box.width).toBeLessThanOrEqual(390);
  await mobile.screenshot({ path: path.join(directory, "mobile-faq.png") });

  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      passed: true,
      directory,
      checks: [
        "announcements tab keeps only notices",
        "faq tab lists faq entries",
        "keyword search hits the body",
        "empty search result message",
        "create from the faq tab stores announcement_kind=faq",
        "mobile search without horizontal overflow",
      ],
    }),
  );
} finally {
  await browser?.close();
  await f.close();
}
