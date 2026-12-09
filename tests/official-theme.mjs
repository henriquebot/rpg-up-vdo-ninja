import assert from "node:assert/strict";
import { themeCSS, encodeThemeCSS, styleSheetURL } from "../src/theme.js";
import { presentationCSS } from "../src/presentation.js";

const { chromium } = await import("playwright");

// Probe the official VDO website and CSS injection. No user media or signalling.
// Fake feeds do not mount video tiles in its DOM. Attach a temporary test video
// with the same class as the official renderer to verify injected CSS.
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 900, height: 600 } });
  await context.routeWebSocket(/.*/, ws => ws.close());
  const page = await context.newPage();
  page.on("response", response => {
    if (response.url().includes("jsdelivr")) console.log("CSS CDN HTTP", response.status(), response.headers()["content-type"], response.url());
  });
  page.on("requestfailed", request => {
    if (request.url().includes("jsdelivr")) console.log("CSS CDN request failed:", request.failure()?.errorText);
  });
  const theme = themeCSS({ theme: "scifi", slots: { probe: "slot_test" } }, [{ id: "probe", color: "#aabbdd" }]);
  const target = new URL("https://vdo.ninja/");
  target.searchParams.set("room", "RPGUPVisualSmoke");
  target.searchParams.set("scene", "");
  target.searchParams.set("fakeguests", "2");
  target.searchParams.set("videodevice", "0");
  target.searchParams.set("audiodevice", "0");
  target.searchParams.set("noaudio", "");
  target.searchParams.set("meterstyle", "2");
  target.searchParams.set("css", styleSheetURL("scifi", "native"));
  target.searchParams.set("base64css", encodeThemeCSS(theme));
  assert.ok(target.href.length <= 6900, "Real VDO URL must not risk nginx 414");
  const response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 40000 });
  assert.equal(response?.status(), 200);
  await page.waitForFunction(() => globalThis.session?.fakeFeeds?.length === 2 &&
    session.fakeFeeds.every(video => video.videoWidth > 0), undefined, { timeout: 45000 });
  const result = await page.evaluate(async () => {
    // Wait for asynchronous external CSS loading before inspecting a tile.
    const tile = document.createElement("video");
    tile.className = "tile";
    tile.dataset.streamid = "slot_test";
    tile.style.width = "320px";
    tile.style.height = "180px";
    document.body.append(tile);
    try {
      for (let i = 0; i < 100; i++) {
        const styles = getComputedStyle(tile);
        if (styles.boxShadow !== "none") return {
          version: session.version,
          meterStyle: session.meterStyle,
          shadow: styles.boxShadow,
          outline: styles.outlineStyle,
          outlineColor: styles.outlineColor,
          appliedColor: styles.getPropertyValue("--c").trim()
        };
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      const styles = getComputedStyle(tile);
      return { meterStyle: session.meterStyle, shadow: styles.boxShadow,
        outline: styles.outlineStyle, appliedColor: styles.getPropertyValue("--c").trim() };
    } finally { tile.remove(); }
  });
  console.log("External CSS computed result", JSON.stringify(result));
  assert.equal(String(result.meterStyle), "2", "Official VDO must recognize native speaker meter");
  assert.notEqual(result.shadow, "none", "Official VDO must apply Sci-fi glow CSS");
  assert.notEqual(result.outline, "none", "Official VDO must apply the camera outline");
  assert.equal(result.appliedColor, "#aabbdd", "Stream ID selects Foundry user color");
  // Upstream compatibility probe: the real VDO website (not our fixture)
  // must accept the documented iframe style command sent by the parent.
  const host = await context.newPage();
  await host.goto("about:blank");
  const betaURL = new URL("https://vdo.ninja/");
  betaURL.searchParams.set("room", "RPGUPBetaProbe");
  betaURL.searchParams.set("push", "rpgup_beta_probe");
  betaURL.searchParams.set("videodevice", "0");
  betaURL.searchParams.set("audiodevice", "0");
  betaURL.searchParams.set("noaudio", "");
  betaURL.searchParams.set("showheader", "");
  await host.evaluate(url => new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("allow", "camera; microphone; autoplay; fullscreen");
    iframe.onload = resolve;
    iframe.onerror = () => reject(new Error("VDO beta iframe indisponível"));
    iframe.src = url;
    document.body.append(iframe);
  }), betaURL.href);
  const header = host.frameLocator("iframe").locator("#header");
  await header.waitFor({ state: "attached" });
  const css = presentationCSS("minimal") + "#header{--rpgup-beta-probe:yes!important}";
  await host.locator("iframe").evaluate((iframe, cssText) =>
    iframe.contentWindow.postMessage({ style: cssText }, "https://vdo.ninja"), css);
  const accepted = await header.evaluate(async element => {
    for (let n = 0; n < 40; n++) {
      if (getComputedStyle(element).getPropertyValue("--rpgup-beta-probe").trim() === "yes") return true;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  });
  assert.equal(accepted, true, "Official VDO.Ninja iframe must accept its documented style postMessage command");
  await host.close();
  // Probe real VDO loading static CSS and inline theme variables together.
  const external = await context.newPage();
  const cssURL = new URL("https://vdo.ninja/");
  cssURL.searchParams.set("room", "RPGUPStylesheetSmoke");
  cssURL.searchParams.set("scene", "");
  cssURL.searchParams.set("fakeguests", "1");
  cssURL.searchParams.set("videodevice", "0");
  cssURL.searchParams.set("noaudio", "");
  cssURL.searchParams.set("css", styleSheetURL("scifi", "minimal"));
  cssURL.searchParams.set("base64css", encodeThemeCSS(theme));
  const extResponse = await external.goto(cssURL.href, { waitUntil: "domcontentloaded", timeout: 40000 });
  assert.equal(extResponse?.status(), 200);
  await external.locator("#gridlayout").waitFor({ state: "attached" });
  const applied = await external.evaluate(async () => {
    const tile = document.createElement("video");
    tile.className = "tile";
    tile.id = "slot_test";
    document.body.appendChild(tile);
    try {
      for (let i = 0; i < 40; i++) {
        const style = getComputedStyle(tile);
        if (style.outlineStyle === "solid" && style.outlineColor === "rgb(170, 187, 221)") return true;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      return false;
    } finally { tile.remove(); }
  });
  assert.equal(applied, true, "External CSS and inline variables must both apply");
  await external.close();
  // Regression from a live user screenshot: selecting adaptive must hide the
  // branding and pack video tiles in the *real upstream VDO document*.
  // Synthetic DOM tiles exercise layout; they are NOT claimed as real WebRTC
  // participants. This avoids mistaking a working API for a working grid.
  const fitPage = await context.newPage();
  const fitURL = new URL("https://vdo.ninja/");
  fitURL.searchParams.set("room", "RPGUPAdaptiveSmoke");
  fitURL.searchParams.set("scene", "");
  fitURL.searchParams.set("fakeguests", "2");
  fitURL.searchParams.set("videodevice", "0");
  fitURL.searchParams.set("audiodevice", "0");
  fitURL.searchParams.set("noaudio", "");
  fitURL.searchParams.set("showheader", "");
  fitURL.searchParams.set("base64css", encodeThemeCSS(presentationCSS("adaptive")));
  assert.ok(fitURL.href.length < 6900, "Presentation CSS URL must stay within safe limit");
  await fitPage.setViewportSize({ width: 252, height: 850 });
  const fitResponse = await fitPage.goto(fitURL.href, { waitUntil: "domcontentloaded", timeout: 40000 });
  assert.equal(fitResponse?.status(), 200);
  await fitPage.locator("#gridlayout").waitFor({ state: "attached" });
  const layouts = [];
  for (const viewport of [{ width:252,height:850 }, { width:252,height:420 }, { width:720,height:300 }, { width:800,height:600 }]) {
    await fitPage.setViewportSize(viewport);
    const layout = await fitPage.evaluate(() => {
    const grid = document.querySelector("#gridlayout");
    const title = document.querySelector("#logoname");
    const results = [];
    for (const n of [2, 4, 6, 8, 12, 16]) {
      grid.replaceChildren();
      for (let i = 0; i < n; i++) {
        const tile = document.createElement("div");
        tile.className = "container_holder_video";
        // Mimic VDO.Ninja updateMixerRun's inline positioning, which previously
        // escaped the adaptive CSS test because synthetic tiles were static.
        tile.style.cssText = "position:absolute;left:0px;top:" + (i * 310) +
          "px;width:252px;height:300px;transition:top 200ms";
        const holder = document.createElement("div");
        holder.className = "holder";
        holder.style.cssText = "position:absolute;top:30px;left:0;width:252px;height:300px";
        const video = document.createElement("video");
        video.className = "tile";
        holder.append(video);
        tile.append(holder);
        grid.append(tile);
      }
      const boxes = [...grid.children].map(el => el.getBoundingClientRect().toJSON());
      const bounds = grid.getBoundingClientRect();
      results.push({
        n,
        display: getComputedStyle(grid).display,
        position: getComputedStyle(grid.firstElementChild).position,
        cardHeight: boxes[0]?.height,
        holderFits: [...grid.children].every(el => {
          const a = el.getBoundingClientRect();
          const b = el.firstElementChild.getBoundingClientRect();
          return Math.abs(a.left - b.left) <= 2 && Math.abs(a.top - b.top) <= 2 &&
            Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2;
        }),
        gaps: boxes.slice(1).filter((box, i) => box.top > boxes[i].top + 2).map(box => box.top - Math.max(...boxes.filter(b => b.top < box.top - 2).map(b => b.bottom))),
        visible: boxes.every(box => box.width > 0 && box.height > 1 && box.top >= 0 && box.bottom <= innerHeight - 28 && box.bottom <= bounds.bottom + 2 && box.right <= bounds.right + 2),
        rowsSeparate: boxes.every((box, i) => boxes.slice(0, i).every(other => box.top >= other.bottom - 2 || box.left >= other.right - 2)),
        scrollbar: grid.scrollHeight > grid.clientHeight + 3
      });
    }
    return { hiddenBrand: getComputedStyle(title).display === "none", results };
  });
    layouts.push({ viewport, ...layout });
  }
  for (const layout of layouts) {
  assert.equal(layout.hiddenBrand, true, "Minimal header must hide VDO branding in the real VDO page");
  for (const record of layout.results) {
    assert.equal(record.display, "grid");
    assert.equal(record.position, "relative", "Real VDO inline absolute position must be overridden");
    assert.equal(record.holderFits, true, "Native VDO holder must follow responsive camera size");
    assert.ok(record.gaps.every(gap => gap >= 0 && gap <= 8),
      `No oversized empty gaps at ${record.n} feeds: ${JSON.stringify(record.gaps)}`);
    assert.equal(record.visible, true, `All ${record.n} camera tiles fit the viewport`);
    assert.equal(record.rowsSeparate, true, `No spaced-out camera tiles at ${record.n} feeds`);
    assert.equal(record.scrollbar, false, `No forced grid scrollbar at ${record.n} feeds`);
  }
  if (layout.viewport.width === 252) assert.ok(layout.results[0].cardHeight > layout.results[3].cardHeight,
    "Eight participants must get smaller tiles than two participants");
  }
  await fitPage.close();
  console.log("Official VDO responsive CSS geometry OK:", JSON.stringify(layouts));
  console.log("Official VDO CSS and meter parse smoke OK:", JSON.stringify(result));
} finally { await browser.close(); }
