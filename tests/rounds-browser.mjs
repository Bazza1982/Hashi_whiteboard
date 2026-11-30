import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { fixture, ADMIN, work } from "./helpers.mjs";

// Two user paths the board must get right, both visible only in a real panel:
// an inheriting card whose board budget changes while its detail is open, and a
// budget field that must refuse a typo instead of letting the server read it as
// a different number.
const lan =
  Object.values(networkInterfaces())
    .flat()
    .find((a) => a?.family === "IPv4" && a.address.startsWith("192.168."))
    ?.address || "127.0.0.1";
const executablePath =
  process.env.WHITEBOARD_CHROME ||
  [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].find(existsSync);
const f = await fixture({ host: "0.0.0.0", accessMode: "free" });
const putWorkflow = async (max_rounds) => {
  const current = (await f.call("/api/workflow")).body.workflow;
  const saved = await f.call("/api/workflow", {
    method: "PUT",
    body: { expected_version: current.version, max_rounds },
  });
  if (saved.status !== 200) throw new Error(JSON.stringify(saved.body));
  return saved.body.workflow;
};
let browser;
try {
  const url = `http://${lan}:${f.server.address().port}`;
  // The card inherits: it carries no budget of its own.
  const card = (
    await f.call("/api/cards", {
      method: "POST",
      body: await f.work("rounds/browser", {
        title: "Inheriting budget card",
        body: "Follows the board budget",
      }),
    })
  ).body.card;
  await putWorkflow("unlimited");

  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-proxy-server"],
  });
  const context = await browser.newContext({
    viewport: { width: 1500, height: 1000 },
  });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await expect(
    page.getByText("绝对自由模式 · 无密钥无限制", { exact: true }),
  ).toBeVisible();
  await page
    .locator(".card-list button")
    .filter({ hasText: "Inheriting budget card" })
    .click();
  const inspector = page.locator(".inspector");
  const budgetLine = inspector
    .locator("small.muted", { hasText: "上限" })
    .first();
  await expect(budgetLine).toContainText("不限制（永不熔断）");

  // Someone else tightens the board budget while this detail stays open. The
  // canvas already followed the new definition; the detail must agree with it
  // instead of keeping the snapshot's "never fuses".
  await putWorkflow(2);
  await expect(budgetLine).toContainText("2 轮");
  await expect(budgetLine).not.toContainText("不限制");
  await expect(
    page.locator(".card-round").filter({ hasText: "第 1/2 轮" }),
  ).toBeVisible();

  // A typo must be refused whole. `parseInt` would have saved 500 or 1.
  // The budget field lives under the collapsed development section.
  await inspector.locator("summary").filter({ hasText: "开发信息" }).click();
  const rounds = inspector.getByLabel(
    "本轮轮次上限（留空继承，填 unlimited 不限制）",
    { exact: true },
  );
  const save = inspector.getByRole("button", { name: "保存内容", exact: true });
  for (const bad of ["500.5", "1e3"]) {
    await rounds.fill(bad);
    await expect(inspector.locator('p.notice[role="alert"]')).toContainText(
      "轮次上限只能是正整数、unlimited，或留空继承。",
    );
    await expect(save).toBeDisabled();
    expect(
      (await f.call(`/api/cards/${card.id}`)).body.card.max_rounds_own,
    ).toBe(null);
  }
  await rounds.fill("500");
  await expect(save).toBeEnabled();
  await save.click();
  await expect
    .poll(
      async () =>
        (await f.call(`/api/cards/${card.id}`)).body.card.max_rounds_own,
    )
    .toBe(500);
  await expect(budgetLine).toContainText("500 轮");
  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      passed: true,
      lanOrigin: url,
      checks: [
        "an open detail follows a board budget changed by someone else",
        "a decimal or exponent budget is refused before it is saved",
        "a whole budget still saves and shows",
      ],
    }),
  );
} finally {
  await browser?.close();
  await f.close();
}
