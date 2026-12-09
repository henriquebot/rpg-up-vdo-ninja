import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { participantURL } from "../src/urls.js";
import { chromium } from "playwright";

// Real VDO UI and signalling, synthetic camera only. No personal room or
// physical camera. A unique room is closed at the end of the test.
const room = "RPGUPTest" + randomUUID().replaceAll("-", "");
const users = ["sender", "nocamera", "later"].map(id => ({ id, name: id, isGM: false }));
const world = { roomId: room, extraQuery: "", audio: "discord", theme: "none", slots: Object.fromEntries(users.map(u => [u.id, "slot_" + u.id + room.slice(-10)])) };
const browser = await chromium.launch({ headless: true, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
async function newGuest(user, noCamera = false) {
  const context = await browser.newContext({ permissions: ["camera"], locale: "en-US" });
  await context.addInitScript(({ noCamera }) => {
    const devices = navigator.mediaDevices;
    const enumerate = devices.enumerateDevices.bind(devices);
    const capture = devices.getUserMedia.bind(devices);
    globalThis.testStreams = [];
    devices.enumerateDevices = async () => (await enumerate()).filter(d => !noCamera || d.kind !== "videoinput");
    devices.getUserMedia = async constraints => {
      if (noCamera && constraints?.video) throw new DOMException("No camera installed", "NotFoundError");
      const stream = await capture(constraints);
      testStreams.push(stream);
      return stream;
    };
    globalThis.testPeers = [];
    const Peer = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = new Proxy(Peer, { construct(target, args, newTarget) {
      const pc = Reflect.construct(target, args, newTarget);
      testPeers.push(pc);
      return pc;
    } });
  }, { noCamera });
  const page = await context.newPage();
  const url = participantURL(world, user, { avatar: "none" }, users, "https://example.test/", null, { optionalCamera: true });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForFunction(() => globalThis.session?.videoDevice === 0 && document.querySelector("#add_camera")?.textContent.trim() === "Join Room", undefined, { timeout: 45000 });
  await page.locator("#container-3").waitFor({ state: "visible" });
  assert.equal(await page.locator("#settingsbutton").isVisible(), false, "Must not auto-join");
  return page;
}
async function selectCamera(page, selector) {
  const select = page.locator(selector);
  await select.waitFor({ state: "visible", timeout: 30000 });
  await page.waitForFunction(sel => [...document.querySelector(sel).options].some(o => /fake|camera/i.test(o.textContent) && !/no camera|disable|none|no video/i.test(o.textContent) && o.value), selector, { timeout: 30000 });
  const value = await select.evaluate(el => [...el.options].find(o => /fake|camera/i.test(o.textContent) && !/no camera|disable|none|no video/i.test(o.textContent) && o.value).value);
  await select.selectOption(value);
}
async function join(page, camera = false) {
  await page.locator("#add_camera").click();
  if (camera) await selectCamera(page, "#videoSourceSelect");
  // The native UI may join directly after a deliberate click if neither
  // input is selected, or present the normal Start confirmation.
  if (await page.locator("#gowebcam").isVisible()) {
    await page.locator("#gowebcam").click({ timeout: 30000 });
  }
  await page.locator("#settingsbutton").waitFor({ state: "visible", timeout: 45000 });
}
async function receivedVideo(page) {
  await page.waitForFunction(async () => {
    for (const pc of testPeers) {
      const stats = await pc.getStats();
      for (const r of stats.values()) if (r.type === "inbound-rtp" && (r.kind === "video" || r.mediaType === "video") && r.framesDecoded > 0) return true;
    }
    return false;
  }, undefined, { timeout: 60000 });
}
async function activeCamera(page) {
  await page.waitForFunction(() => testStreams.some(s => s.getVideoTracks().some(t => t.readyState === "live" && t.enabled)), undefined, { timeout: 30000 });
}
try {
  const sender = await newGuest(users[0]);
  await join(sender, true);
  await activeCamera(sender);
  const noCamera = await newGuest(users[1], true);
  await join(noCamera);
  await receivedVideo(noCamera);
  assert.equal(await noCamera.evaluate(() => testStreams.some(s => s.getVideoTracks().some(t => t.readyState === "live"))), false);
  const later = await newGuest(users[2]);
  await join(later);
  await receivedVideo(later);
  await later.locator("#settingsbutton").click();
  await selectCamera(later, "#videoSource3");
  await activeCamera(later);
  // Verify the newly enabled camera is actually sent to an existing peer.
  await noCamera.waitForFunction(async () => {
    const tracks = new Set();
    for (const pc of testPeers) {
      const stats = await pc.getStats();
      for (const r of stats.values()) if (r.type === "inbound-rtp" && (r.kind === "video" || r.mediaType === "video") && r.framesDecoded > 0) tracks.add(r.trackIdentifier || r.id);
    }
    return tracks.size >= 2;
  }, undefined, { timeout: 60000 });
  console.log("Native Join Room, camera selection, no-camera reception and later camera publishing passed.");
} finally {
  await browser.close();
}
