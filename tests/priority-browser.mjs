import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { fixture } from "./helpers.mjs";

// The priority field is only real if it renders and if clicking it saves: a
// server-side test cannot see a missing badge, a badge that sits on top of the
// status pill, or a dropdown that looks right and writes nothing.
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
let browser;
try {
  const url = `http://${lan}:${f.server.address().port}`;
  const make = async (key, extra) =>
    (
      await f.call("/api/cards", {
        method: "POST",
        body: await f.work(key, extra),
      })
    ).body.card;
  const urgent = await make("priority/browser-p0", {
    title: "Urgent release blocker",
    priority: "p0",
  });
  const queued = await make("priority/browser-p1", {
    title: "Queued cleanup",
    priority: "p1",
  });
  const plain = await make("priority/browser-none", {
    title: "Untriaged idea",
  });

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

  const card = (id) => page.locator(`.board-card[data-card-id="${id}"]`);

  // 1. The badge renders the word, not just a colour, and the unset card shows
  //    nothing at all.
  const urgentBadge = card(urgent.id).locator(".priority-badge");
  const queuedBadge = card(queued.id).locator(".priority-badge");
  await expect(urgentBadge).toHaveText("P0");
  await expect(queuedBadge).toHaveText("P1");
  await expect(card(plain.id).locator(".priority-badge")).toHaveCount(0);

  // 2. The colour really differs per level — read the computed style, because a
  //    class that never resolves would still pass a text assertion.
  const colour = (badge) => badge.evaluate((el) => getComputedStyle(el).color);
  const p0Colour = await colour(urgentBadge);
  const p1Colour = await colour(queuedBadge);
  expect(p0Colour).not.toBe(p1Colour);
  expect(p0Colour).toBe("rgb(180, 35, 24)");
  expect(p1Colour).toBe("rgb(165, 90, 8)");

  // 3. The badge does not push the status pill out of the card.
  await expect(card(urgent.id).locator(".card-eyebrow .badge")).toBeVisible();

  // 4. Order: P0 first, then P1, then the card that never set one.
  const titles = await page.locator(".card-list button strong").allInnerTexts();
  const order = [urgent.title, queued.title, plain.title].map((t) =>
    titles.indexOf(t),
  );
  expect(order.every((index) => index >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));

  // 5. Filtering by P0 keeps the urgent card and hides the others.
  await page.getByLabel("筛选优先级").selectOption("p0");
  await expect(card(urgent.id)).toHaveCount(1);
  await expect(card(queued.id)).toHaveCount(0);
  await expect(card(plain.id)).toHaveCount(0);
  await page.getByLabel("筛选优先级").selectOption("");
  await expect(card(plain.id)).toHaveCount(1);

  // 6. The drawer changes it for real: pick P2, save, and the server agrees.
  await page
    .locator(".card-list button")
    .filter({ hasText: plain.title })
    .click();
  const inspector = page.locator(".inspector");
  await inspector.getByLabel("优先级").selectOption("p2");
  await inspector
    .getByRole("button", { name: "保存内容", exact: true })
    .click();
  await expect
    .poll(
      async () => (await f.call(`/api/cards/${plain.id}`)).body.card.priority,
    )
    .toBe("p2");
  await expect(card(plain.id).locator(".priority-badge")).toHaveText("P2");
  // Clearing it puts the card back to no badge at all.
  await inspector.getByLabel("优先级").selectOption("");
  await inspector
    .getByRole("button", { name: "保存内容", exact: true })
    .click();
  await expect
    .poll(
      async () => (await f.call(`/api/cards/${plain.id}`)).body.card.priority,
    )
    .toBe("");
  await expect(card(plain.id).locator(".priority-badge")).toHaveCount(0);

  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      passed: true,
      lanOrigin: url,
      checks: [
        "a P0/P1 badge renders its word and an unset card renders none",
        "P0 and P1 render in different colours",
        "the sidebar orders P0 before P1 before unset",
        "the priority filter keeps only the chosen level",
        "the drawer saves a new priority and clears it",
      ],
    }),
  );
} finally {
  await browser?.close();
  await f.close();
}
