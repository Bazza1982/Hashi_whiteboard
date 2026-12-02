import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { fixture } from "./helpers.mjs";

// Urgency has to survive the arrangement, not just the list. This drives the
// real canvas: two independent cards in one topic, a planned P0 and a running
// P3, then the actual "tidy" button, then the coordinates the browser paints.
// A server-side test cannot see that the canvas still stacks the P3 on top.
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
  const urgent = await make("priority/tidy-canvas-p0", {
    title: "Canvas urgent not started",
    priority: "p0",
    status: "planned",
  });
  const low = await make("priority/tidy-canvas-p3", {
    title: "Canvas low already running",
    priority: "p3",
    status: "in_progress",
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
  const card = (id) => page.locator(`.board-card[data-card-id="${id}"]`);
  await expect(card(urgent.id)).toBeVisible();
  await expect(card(low.id)).toBeVisible();

  // 1. The sidebar already reads urgency first. That is the order the
  //    arrangement has to reproduce, so it is captured before the click.
  const titles = await page.locator(".card-list button strong").allInnerTexts();
  const urgentAt = titles.indexOf(urgent.title);
  const lowAt = titles.indexOf(low.title);
  expect(urgentAt).toBeGreaterThanOrEqual(0);
  expect(lowAt).toBeGreaterThanOrEqual(0);
  expect(urgentAt).toBeLessThan(lowAt);

  // 2. Arrange the board exactly the way a reader would.
  await page.getByRole("button", { name: "一键整理", exact: true }).click();

  // 3. The stored coordinates must put the P0 above the P3 even though the P3
  //    is the one that is running.
  await expect
    .poll(
      async () => {
        const board = (await f.call("/api/board")).body;
        const a = board.cards.find((c) => c.id === urgent.id).position;
        const b = board.cards.find((c) => c.id === low.id).position;
        return a.y < b.y;
      },
      { timeout: 12000 },
    )
    .toBe(true);

  // 4. And the canvas really paints them that way — coordinates that only exist
  //    in the database would not be a fix a reader can see.
  await expect
    .poll(
      async () => {
        const a = await card(urgent.id).boundingBox();
        const b = await card(low.id).boundingBox();
        return a && b ? a.y < b.y : false;
      },
      { timeout: 12000 },
    )
    .toBe(true);

  expect(errors).toEqual([]);
  console.log(
    JSON.stringify({
      passed: true,
      lanOrigin: url,
      checks: [
        "the sidebar orders a planned P0 above a running P3",
        "arranging the board keeps the P0 above the P3 in stored coordinates",
        "the canvas paints the P0 above the P3",
      ],
      positions: {
        urgent: (await f.call("/api/board")).body.cards.find(
          (c) => c.id === urgent.id,
        ).position,
        low: (await f.call("/api/board")).body.cards.find(
          (c) => c.id === low.id,
        ).position,
      },
    }),
  );
} finally {
  await browser?.close();
  await f.close();
}
