// Clicks through the real pages in Chromium. Needs Playwright:
//   npm install --no-save playwright && npx playwright install chromium
//   node --test tests/pages.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { chromium } from "playwright";

const TYPES = { html: "text/html", css: "text/css", js: "text/javascript" };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname.replace(/\/$/, "/index.html");
  try {
    const body = await readFile(new URL(`..${path}`, import.meta.url));
    res.writeHead(200, { "content-type": TYPES[path.split(".").pop()] ?? "application/octet-stream" }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const HOME = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
after(async () => { await browser.close(); server.close(); });

function onPage(name, path, options, check) {
  test(name, async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, ...options });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(HOME + path);
    await check(page);
    assert.deepEqual(errors, []);
    await page.close();
  });
}
const status = (page, text) => page.waitForFunction((t) => document.querySelector("#status").textContent.includes(t), text);
const count = (page) => page.locator("#servers li").count();

onPage("splitting strands the old leader's writes, and repairing discards them", "raft.html", {}, async (page) => {
  await page.click("#speed button:last-child");
  await status(page, "is the leader");
  await page.click("#split");
  await status(page, "still thinks it leads");
  assert.equal(await page.locator(".node .role", { hasText: "Leader (cut off)" }).count(), 1);
  await page.locator("#feed", { hasText: "can't commit it" }).waitFor();
  await page.click("#heal");
  await page.locator("#feed", { hasText: "never reached a majority" }).waitFor();
  await status(page, "is the leader");
  assert.equal(await page.locator("#checks li").count(), 5);
  assert.equal(await page.locator("#checks li.fail").count(), 0);
});

onPage("losing the majority is explained, and can be undone", "raft.html", {}, async (page) => {
  await page.click("#speed button:last-child");
  for (let i = 0; i < 3; i++) { await status(page, "is the leader"); await page.click("#crash-leader"); await page.waitForTimeout(250); }
  await status(page, "Only 2 of 5 servers are up");
  await page.click("#write");
  await page.locator(".toast", { hasText: "Only 2 of 5" }).waitFor();
  await page.click("#heal");
  await status(page, "is the leader");
});

onPage("Step pauses and moves on; less motion starts paused", "raft.html", { reducedMotion: "reduce" }, async (page) => {
  assert.equal(await page.textContent("#pause"), "Play");
  assert.equal(await page.textContent("#clock"), "0.0 s");
  for (let i = 0; i < 30; i++) await page.click("#step");
  await status(page, "is the leader");
  const clock = await page.textContent("#clock");
  assert.notEqual(clock, "0.0 s");
  await page.waitForTimeout(300);
  assert.equal(await page.textContent("#clock"), clock);
});

onPage("a server's menu works from the keyboard", "raft.html", {}, async (page) => {
  await page.locator(".node").nth(1).focus();
  await page.keyboard.press("Enter");
  const focused = () => page.evaluate(() => document.activeElement.textContent);
  assert.equal(await focused(), "Crash S2");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), "Cut off from network");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.locator(".node.down").waitFor();
  assert.equal(await page.locator("#popover").isHidden() || (await page.waitForSelector("#popover", { state: "hidden" })) === null, true);
});

for (const [how, options, press] of [
  ["mouse", {}, async (page, b) => { await b.hover(); await b.click(); }],
  ["touch", { hasTouch: true, viewport: { width: 375, height: 667 } }, (page, b) => b.tap()],
  ["keyboard", {}, async (page, b) => { await b.focus(); await page.keyboard.press("Enter"); }],
]) {
  onPage(`each server's Remove button works (${how})`, "hashing.html", options, async (page) => {
    assert.equal(await count(page), 4);
    await press(page, page.getByRole("button", { name: "Remove Server B" }));
    assert.equal(await count(page), 3);
    assert.equal(await page.textContent("#change"), "Removed Server B (4 → 3 servers)");
    if (how === "keyboard") assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Remove Server C");
  });
}

onPage("dragging the slider reports the whole drag", "hashing.html", {}, async (page) => {
  await page.locator("#vnodes").evaluate((el) => {
    for (const v of [30, 20, 5]) { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); }
  });
  await page.locator("#change", { hasText: "Virtual nodes 40 → 5" }).waitFor();
});

for (const path of ["", "raft.html", "hashing.html"]) {
  onPage(`${path || "index.html"} fits a phone`, path, { viewport: { width: 375, height: 667 } }, async (page) => {
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    assert.ok((await page.locator(".nav").boundingBox()).height < 64, "the menu stays on one line");
  });
}
