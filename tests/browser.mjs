import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Optional development-only dependency; never ships with the Foundry module.
const { chromium } = await import(process.env.PLAYWRIGHT_PACKAGE ? pathToFileURL(process.env.PLAYWRIGHT_PACKAGE).href : "playwright");
const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const mime = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml" };
const avatarSVG = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#285b8a"/><circle cx="256" cy="256" r="190" fill="#e9b35a"/></svg>';
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (pathname === "/tests/users/avatar-gm.webp") {
      response.setHeader("Content-Type", "image/svg+xml");
      response.end(avatarSVG); // No CORS header, like the user's Foundry assets.
      return;
    }
    const file = path.resolve(root, "." + pathname);
    if (!file.startsWith(root + path.sep) && file !== root) throw new Error("Path outside fixture");
    response.setHeader("Content-Type", mime[path.extname(file)] ?? "text/plain");
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
let navigations = 0;
const screenshotDirectory = path.join(root, "test-results");
await mkdir(screenshotDirectory, { recursive: true });
async function openSettings(page) {
  if (await page.locator("#rpgup-vdo-world-config").count()) return;
  await page.evaluate(() => game.modules.get("rpgup-vdo-ninja").api.toggleOptions());
  await page.locator("#rpgup-vdo-world-config").waitFor({ state: "visible" });
}
async function dockTab(page, key) {
  await openSettings(page);
  const tab = page.locator(`#rpgup-vdo-world-config #rpgup-world-tab-${key}`);
  if (!await tab.isVisible()) {
    await page.getByRole("button", { name: "Minha câmera", exact: true }).click();
  }
  await tab.click();
  assert.equal(await tab.getAttribute("aria-selected"), "true", `Personal tab ${key} should become selected`);
}
async function worldTab(page, key) {
  await openSettings(page);
  const tab = page.locator(`#rpgup-vdo-world-config #rpgup-world-tab-${key}`);
  if (!await tab.isVisible()) {
    const group = ["general", "participants", "appearance"].includes(key) ? "Mesa" : "Avançado";
    await page.getByRole("button", { name: group, exact: true }).click();
  }
  await tab.click();
  assert.equal(await tab.getAttribute("aria-selected"), "true", `World tab ${key} should become selected`);
}
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  console.log(`Chromium ${browser.version()}; ApplicationV2 fixture; VDO iframe interceptado, sem câmera/rede de mídia.`);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("https://images.example/**", route => route.fulfill({ contentType: "image/svg+xml", headers: { "Access-Control-Allow-Origin": "*" }, body: avatarSVG.replace("#e9b35a", "#eb4747") }));
  await context.route("https://vdo.ninja/**", route => {
    navigations++;
    return route.fulfill({ contentType: "text/html", body: `<title>VDO fixture</title><p>Iframe controlado, sem mídia</p><button id="join-fixture">Join Room</button><script>
      document.querySelector("#join-fixture").onclick = () => parent.postMessage({action:"joining-room"}, "*");
      window.addEventListener("message", event => {
        if (event.source !== parent) return;
        if (event.data.getDeviceList) parent.postMessage({cib:event.data.cib,deviceList:[{kind:"audioinput"},{kind:"videoinput",label:"Camera A"},{kind:"videoinput",label:"Camera B"}]}, "*");
        if ("changeVideoDevice" in event.data) document.body.dataset.cameraIndex = event.data.changeVideoDevice;
      });
    </script>` });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(base + "/tests/harness.html");
  await page.waitForFunction(() => globalThis.fixtureReady && document.querySelector("iframe"));
  assert.equal(await page.locator("#rpgup-vdo-world-config").count(), 0);
  assert.equal(await page.locator("#rpgup-vdo-room").getAttribute("data-dock"), "left", "Novo usuário começa com dock à esquerda");
  assert.equal(await page.locator(".window-header [data-action=toggleModuleSettings]").count(), 1);
  assert.equal(await page.locator(".window-header [data-action=undock]").count(), 1);
  assert.equal(await page.locator(".window-header [data-action=reloadRoom]").count(), 1);
  assert.equal(await page.locator("#rpgup-vdo-room > .window-header").isVisible(), false, "Dock não mostra barra de título");
  assert.equal(await page.locator(".rpgup-vdo-quick-controls").count(), 0, "Não inserir engrenagem no canvas");
  assert.equal(await page.getByRole("button", { name: "Opções VDO.Ninja", exact: true }).count(), 0,
    "Do not inject extra buttons into the right-hand Settings tab");
  assert.equal(await page.locator(".rpgup-hud-tab, .rpgup-sidebar-pane").count(), 0,
    "No custom sidebar tabs or panels");
  assert.equal(await page.evaluate(() => fixture.menuSpec("worldConfig").restricted), false,
    "GM and players must have the native module settings menu");
  const closedHost = await page.locator(".rpgup-frame-host").boundingBox();
  assert.ok(closedHost.height >= 560, "Controles escondidos deixam a sala ocupar toda a janela");
  const initialLoads = navigations;
  const roomBeforeReload = await page.locator("iframe").getAttribute("src");
  await page.evaluate(() => { globalThis.sameWorld = true; globalThis.originalFrame = document.querySelector("iframe"); });
  await openSettings(page);
  await dockTab(page, "connect");
  await page.getByRole("button", { name: "Recarregar sala VDO", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("iframe").contentWindow !== null);
  await page.locator("iframe").contentFrame().locator("p").waitFor();
  assert.equal(navigations, initialLoads + 1, "Reload navega só o iframe uma vez");
  assert.equal(await page.locator("iframe").getAttribute("src"), roomBeforeReload);
  assert.equal(await page.evaluate(() => sameWorld && originalFrame === document.querySelector("iframe")), true);
  assert.equal(await page.locator(".window-header [data-action=toggleModuleSettings]").innerText(), "");
  await page.locator("iframe").contentFrame().locator("p").waitFor();
  assert.equal(await page.locator("iframe").count(), 1);
  assert.equal(await page.locator('#rpgup-world-tab-connect').getAttribute("aria-selected"), "true");
  assert.equal(await page.locator('#rpgup-world-tab-window').innerText(), "", "Guias usam apenas ícones");
  assert.equal(await page.locator('#rpgup-vdo-world-config [role="tab"][aria-selected="true"]').count(), 1);
  await page.locator("#rpgup-vdo-world-config [aria-label='Iniciar tour guiado']").click();
  assert.match(await page.locator("#rpgup-vdo-world-config .rpgup-tour").innerText(), /sala/i);
  await page.locator("#rpgup-vdo-world-config .rpgup-tour-next").click();
  await page.locator("#rpgup-vdo-world-config .rpgup-tour-close").click();
  assert.equal(await page.locator("#rpgup-vdo-world-config .rpgup-tour").isVisible(), false);
  await page.screenshot({ path: path.join(screenshotDirectory, "dock-settings-desktop.png") });
  const initial = navigations;
  const initialURL = await page.locator("iframe").getAttribute("src");
  assert.equal(new URL(initialURL).searchParams.has("hideheader"), false, "VDO.Ninja não deve esconder o cabeçalho original");
  assert.equal(new URL(initialURL).searchParams.has("showheader"), true, "Barra nativa superior deve permanecer visível no iframe");
  assert.equal(new URL(initialURL).searchParams.get("push"), "slot_gm");
  assert.equal(new URL(initialURL).searchParams.get("showlabels"), "rounded");
  const initialCSS = decodeURIComponent(atob(new URL(initialURL).searchParams.get("base64css")));
  assert.match(initialCSS, /#d3a45a/);
  assert.match(initialCSS, /#3399cc/);
  assert.doesNotMatch(initialCSS, /data-speaking/, "Discord does not provide VDO voice activity");
  assert.ok(new URL(initialURL).searchParams.get("avatar").startsWith("data:image/webp;base64,"), "Avatar sem CORS vira uma imagem autossuficiente");
  assert.ok(new URL(initialURL).searchParams.get("avatar")?.startsWith("data:image/webp;base64,"), "Mesmo com limite de URL, avatar deve continuar embutido");
  const preparedDimensions = await page.evaluate(async src => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, new URL(initialURL).searchParams.get("avatar"));
  assert.ok(preparedDimensions[0] >= 256 && preparedDimensions[1] >= 256, "No modo adaptativo, avatar ainda precisa cobrir a largura usual da dock sem estourar a URL");
  assert.ok(initialURL.length <= 6900, "Nunca enviar request URI grande o bastante para o nginx responder 414");
  assert.equal(await page.locator('[name="Câmera padrão"], [name="Interface VDO"], [name="Self-preview"]').count(), 0);
  await dockTab(page, "window");
  assert.match(await page.locator('.rpgup-personal-window .rpgup-field:has(input[type="checkbox"]) .rpgup-info-icon').getAttribute("title"), /não liga sua câmera/i);
  await dockTab(page, "avatar");
  assert.match(await page.locator('.rpgup-personal-avatar .rpgup-field:has(select[name="Placeholder"]) .rpgup-info-icon').getAttribute("data-tooltip"), /cada sessão/);
  await dockTab(page, "window");
  assert.equal((await page.locator("iframe").getAttribute("allow")).includes("microphone"), false);
  assert.equal(await page.locator("iframe").getAttribute("sandbox"), null);
  for (const dock of ["left", "right", "top", "bottom", "floating"]) {
    await page.getByRole("combobox", { name: "Posição do dock", exact: true }).selectOption(dock);
    const geometry = await page.locator("#rpgup-vdo-room").boundingBox();
    assert.ok(geometry.width >= 320 && geometry.height >= 240);
    assert.ok(geometry.x >= 0 && geometry.y >= 0 && geometry.x + geometry.width <= 1440 && geometry.y + geometry.height <= 900,
      `Dock ${dock} escaped viewport: ${JSON.stringify(geometry)}`);
    const iface = await page.locator("#interface").boundingBox();
    if (dock === "left") {
      assert.equal(geometry.x, 0);
      assert.equal(geometry.y, 0);
      assert.equal(geometry.height, 900);
      assert.ok(iface.x >= geometry.x + geometry.width, "Canvas após dock esquerda");
    }
    if (dock === "right") {
      assert.equal(geometry.x + geometry.width, 1440);
      assert.equal(geometry.y, 0);
      assert.equal(geometry.height, 900);
      assert.ok(iface.x + iface.width <= geometry.x);
    }
    if (dock === "top") {
      assert.equal(geometry.x, 0);
      assert.equal(geometry.y, 0);
      assert.equal(geometry.width, 1440);
      assert.ok(iface.y >= geometry.y + geometry.height);
    }
    if (dock === "bottom") {
      assert.equal(geometry.x, 0);
      assert.equal(geometry.y + geometry.height, 900);
      assert.equal(geometry.width, 1440);
      assert.ok(iface.y + iface.height <= geometry.y);
    }
    if (dock === "floating") assert.equal(iface.width, 1440);
  }
  await page.evaluate(async () => { await game.modules.get("rpgup-vdo-ninja").api.openDock(); await game.modules.get("rpgup-vdo-ninja").api.openDock(); });
  assert.equal(await page.locator("iframe").count(), 1);
  assert.equal(navigations, initial, "Dock/rerender não deve navegar ou recriar o iframe");
  assert.ok(await page.evaluate(async () => (await fixture.dock()).frontCount >= 3), "Reabrir chama bringToFront sem recarregar a sala");
  await page.getByRole("combobox", { name: "Posição do dock", exact: true }).selectOption("left");
  await page.getByRole("combobox", { name: "Posição do dock", exact: true }).selectOption("floating");
  assert.equal(await page.locator("#rpgup-vdo-room > .window-header").isVisible(), true, "Janela flutuante recupera cabeçalho");
  assert.equal(await page.locator(".rpgup-vdo-quick-controls").count(), 0);
  assert.equal(await page.getByRole("combobox", { name: "Posição do dock", exact: true }).inputValue(), "floating");
  assert.equal(navigations, initial, "Desacoplar não deve recarregar a sala");
  await page.getByRole("button", { name: "Diminuir zoom", exact: true }).click();
  await page.getByRole("button", { name: "Diminuir zoom", exact: true }).click();
  assert.equal(await page.locator("iframe").evaluate(node => node.style.transform), "scale(0.8)");
  assert.equal(navigations, initial, "Zoom não deve recarregar a sala");
  await dockTab(page, "avatar");
  await page.getByRole("combobox", { name: "Placeholder", exact: true }).selectOption("custom");
  await page.getByRole("textbox", { name: "URL do placeholder", exact: true }).fill("https://images.example/avatar.webp");
  assert.equal(await page.locator("iframe").getAttribute("src"), initialURL);
  await dockTab(page, "connect");
  await page.getByRole("button", { name: "Aplicar / reconectar", exact: true }).click();
  await page.waitForFunction(previous => document.querySelector("iframe").src !== previous, initialURL);
  await page.locator("iframe").contentFrame().locator("p").waitFor();
  assert.equal(new URL(await page.locator("iframe").getAttribute("src")).searchParams.has("view"), false);
  await worldTab(page, "general");
  await page.locator(".rpgup-config-form").waitFor();
  assert.equal(await page.locator("#rpgup-world-tab-general").getAttribute("aria-selected"), "true");
  await worldTab(page, "appearance");
  assert.equal(await page.getByRole("combobox", { name: "theme" }).inputValue(), "modern");
  assert.equal(await page.locator(".rpgup-camera-demo-frame").count(), 1, "Theme picker previews a sample camera");
  await page.getByRole("combobox", { name: "theme" }).selectOption("scifi");
  const glow = await page.locator(".rpgup-camera-demo-frame").evaluate(node => getComputedStyle(node).boxShadow);
  assert.notEqual(glow, "none", "Sci-fi glow must be visible");
  assert.match(glow, /rgb/);
  await page.screenshot({ path: path.join(screenshotDirectory, "theme-scifi-preview.png") });
  assert.equal(await page.getByRole("button", { name: "Simular fala na prévia" }).isDisabled(), true, "Discord cannot detect VDO speech");
  for (const value of ["scifi", "neon", "rustic", "fantasy", "none", "modern"]) {
    await page.getByRole("combobox", { name: "theme" }).selectOption(value);
  }
  assert.match(await page.locator("#rpgup-world-pane-appearance").innerText(), /Discord não informa/);
  await worldTab(page, "advanced");
  await page.getByRole("combobox", { name: "vdoOption" }).selectOption("codec");
  assert.match(await page.locator(".rpgup-option-editor .rpgup-help").innerText(), /Codec|codec/);
  await page.getByRole("combobox", { name: "vdoOptionChoice" }).selectOption("vp9");
  await page.getByRole("button", { name: "Adicionar parâmetro VDO" }).click();
  assert.match(await page.locator('input[name="extraQuery"]').inputValue(), /codec=vp9/);
  assert.equal((await page.evaluate(() => fixture.config())).extraQuery, "password=Fixture123", "Options editor does not auto-save");
  await page.getByRole("button", { name: "Remover parâmetro codec" }).click();
  assert.equal(await page.locator('input[name="extraQuery"]').inputValue(), "password=Fixture123");
  await worldTab(page, "appearance");
  assert.equal(await page.getByRole("button", { name: "Simular fala na prévia" }).isDisabled(), true);
  await worldTab(page, "audioFilters");
  // Theme V2 regression: the same AppV2 must be legible in Light and Dark,
  // including the audio filters tab, active icons, select menus and footer.
  const mediaURLBeforeThemeCheck = await page.locator("iframe").getAttribute("src");
  for (const mode of ["light", "dark"]) {
    await page.evaluate(value => document.body.classList.toggle("theme-light", value === "light"), mode);
    const visual = await page.evaluate(() => {
      const get = selector => getComputedStyle(document.querySelector(selector));
      const app = get("#rpgup-vdo-world-config");
      const tabElement = document.querySelector("#rpgup-vdo-world-config #rpgup-world-tab-audioFilters");
      const tab = getComputedStyle(tabElement);
      const nav = get("#rpgup-vdo-world-config .rpgup-tab-bar");
      const select = get('#rpgup-vdo-world-config select[name="audioFilterPreset"]');
      const footer = get("#rpgup-vdo-world-config .rpgup-config-footer");
      const help = get("#rpgup-world-pane-audioFilters .rpgup-help");
      const label = get("#rpgup-world-pane-audioFilters .rpgup-audio-filter-toggle > span");
      const parse = color => {
        const parts = color.match(/[\d.]+/g)?.map(Number) ?? [];
        return parts.slice(0, 3).map(x => {
          const v = x / 255;
          return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
        });
      };
      const luminance = color => parse(color).reduce((sum, value, index) => sum + value * [.2126,.7152,.0722][index], 0);
      const cssColor = value => {
        const hex = value.trim().match(/^#([\da-f]{6})$/i);
        if (!hex) return value;
        const code = hex[1];
        return `rgb(${parseInt(code.slice(0, 2), 16)}, ${parseInt(code.slice(2, 4), 16)}, ${parseInt(code.slice(4, 6), 16)})`;
      };
      const contrast = (fg,bg) => {
        const a=luminance(fg), b=luminance(bg);
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      };
      return {
        text: app.color, tabColor: tab.color, tabBg: tab.backgroundColor,
        navBg: nav.backgroundColor, selectColor: select.color, selectBg: select.backgroundColor,
        selectScheme: select.colorScheme, footerBg: footer.backgroundColor, footerColor: footer.color,
        helpColor: help.color, labelColor: label.color,
        selectSurface: select.getPropertyValue("--rpgup-surface"),
        tabSelected: tabElement.getAttribute("aria-selected"),
        contrastSelect: contrast(select.color, cssColor(select.getPropertyValue("--rpgup-surface"))),
        contrastTab: contrast(cssColor(tab.getPropertyValue("--rpgup-tab-selected-text")), cssColor(tab.getPropertyValue("--rpgup-tab-selected"))),
        contrastFooter: contrast(footer.color, footer.backgroundColor)
      };
    });
    assert.ok(visual.contrastSelect >= 4.5, `${mode}: dropdown text contrast, ${JSON.stringify(visual)}`);
    assert.equal(visual.tabSelected, "true", `${mode}: expected the audio filters tab to remain selected`);
    assert.ok(visual.contrastTab >= 4.5, `${mode}: selected icon theme tokens contrast, ${JSON.stringify(visual)}`);
    assert.ok(visual.contrastFooter >= 4.5, `${mode}: footer text contrast, ${JSON.stringify(visual)}`);
    assert.equal(visual.selectScheme, mode, `${mode}: native dropdown must match Foundry theme`);
    assert.equal(visual.navBg, visual.footerBg, `${mode}: tabs and footer share theme background`);
    assert.equal(visual.labelColor, visual.text, `${mode}: audio labels inherit window text`);
    await page.screenshot({ path: path.join(screenshotDirectory, `audio-filters-${mode}.png`) });
    if (mode === "light") {
      await worldTab(page, "participants");
      await page.screenshot({ path: path.join(screenshotDirectory, "participants-light.png") });
      await worldTab(page, "appearance");
      await page.screenshot({ path: path.join(screenshotDirectory, "appearance-light.png") });
      await worldTab(page, "advanced");
      await page.screenshot({ path: path.join(screenshotDirectory, "advanced-light.png") });
      await worldTab(page, "audioFilters");
    }
  }
  assert.equal(await page.locator("iframe").getAttribute("src"), mediaURLBeforeThemeCheck, "Theme switch must not reconnect media");
  assert.equal(await page.evaluate(() => fixture.config().audio), "discord", "Theme check must not edit world settings");
  assert.equal(await page.getByRole("combobox", { name: "audioFilterPreset" }).inputValue(), "voice", "Legacy worlds start with safe voice preset");
  assert.match(await page.locator("#rpgup-world-pane-audioFilters").innerText(), /Discord/);
  assert.equal(await page.locator('input[name="filter_denoise"]').isChecked(), true);
  assert.equal(await page.locator('input[name="filter_noiseGate"]').isChecked(), false);
  await page.getByRole("combobox", { name: "audioFilterPreset" }).selectOption("enhanced");
  assert.equal(await page.locator('input[name="filter_noiseGate"]').isChecked(), true);
  await page.getByRole("combobox", { name: "audioFilterPreset" }).selectOption("custom");
  await page.locator('input[name="filter_noiseGate"]').uncheck();
  assert.equal((await page.evaluate(() => fixture.config())).audioFilters.preset, "voice", "Audio changes do not auto-save");
  await page.getByRole("combobox", { name: "audioFilterPreset" }).selectOption("voice");
  await worldTab(page, "general");
  await page.locator("#rpgup-vdo-world-config [aria-label='Iniciar tour guiado']").click();
  assert.match(await page.locator("#rpgup-vdo-world-config .rpgup-tour").innerText(), /sala/i);
  await page.locator("#rpgup-vdo-world-config .rpgup-tour-close").click();
  await worldTab(page, "participants");
  await page.getByRole("textbox", { name: "Stream ID de Jogador A", exact: true }).fill("draft_reload");
  const beforeDraftReload = await page.locator("iframe").getAttribute("src");
  await page.evaluate(() => document.querySelector('[data-action="reloadRoom"]').click());
  await page.locator("iframe").contentFrame().locator("p").waitFor();
  assert.equal((await page.evaluate(() => fixture.config().slots)).p1, "slot_a");
  assert.equal(await page.getByRole("textbox", { name: "Stream ID de Jogador A", exact: true }).inputValue(), "draft_reload");
  assert.equal(await page.locator("iframe").getAttribute("src"), beforeDraftReload);
  await page.getByRole("textbox", { name: "Stream ID de Jogador A", exact: true }).fill("slot_a");
  await worldTab(page, "general");
  assert.match(await page.locator('.rpgup-field:has(select[name="directorUserId"]) .rpgup-info-icon').getAttribute("data-tooltip"), /Scene Preview/);
  await worldTab(page, "participants");
  assert.equal(await page.getByRole("textbox", { name: "Solo link OBS", exact: false }).count(), 3);
  await page.waitForFunction(() => document.querySelector('input[aria-label="Link de entrada no navegador de Jogador A"]')?.value.startsWith("https://vdo.ninja/"));
  const browserJoin = new URL(await page.getByRole("textbox", { name: "Link de entrada no navegador de Jogador A" }).inputValue());
  assert.equal(browserJoin.searchParams.get("room"), "FixtureRoom123");
  assert.equal(browserJoin.searchParams.get("push"), "slot_a");
  assert.equal(browserJoin.searchParams.get("label"), "Jogador A");
  assert.equal(browserJoin.searchParams.get("password"), "Fixture123");
  assert.equal(browserJoin.searchParams.has("view"), false, "Link de jogador publica, não é viewer OBS");
  assert.equal(browserJoin.searchParams.has("avatar"), false, "Link curto não incorpora avatar grande");
  assert.equal(browserJoin.searchParams.has("base64css"), true, "Link curto conserva as bordas");
  assert.ok(browserJoin.href.length < 1800, "Link curto continua compacto");
  assert.equal(await page.getByRole("button", { name: "Copiar link curto de entrada de Jogador A" }).isEnabled(), true);
  await page.getByRole("button", { name: "Copiar link completo de entrada de Jogador A" }).waitFor({ state: "visible" });
  await worldTab(page, "general");
  await page.getByRole("combobox", { name: "audio", exact: true }).selectOption("vdo");
  await worldTab(page, "audioFilters");
  assert.match(await page.locator("#rpgup-world-pane-audioFilters").innerText(), /microfone do VDO/);
  await page.getByRole("combobox", { name: "audioFilterPreset" }).selectOption("enhanced");
  await worldTab(page, "appearance");
  const talking = page.getByRole("button", { name: "Simular fala na prévia" });
  assert.equal(await talking.isEnabled(), true);
  await talking.click();
  assert.equal(await page.locator(".rpgup-camera-demo-frame").getAttribute("class"), "rpgup-camera-demo-frame rpgup-camera-demo-speaking");
  await talking.click();
  await worldTab(page, "general");
  await page.getByRole("combobox", { name: "directorUserId", exact: true }).selectOption("gm1");
  await page.getByRole("combobox", { name: "quality", exact: true }).selectOption("economy");
  assert.equal(await page.getByRole("combobox", { name: "roomLayout", exact: true }).inputValue(), "native");
  await page.getByRole("combobox", { name: "roomLayout", exact: true }).selectOption("compact");
  await worldTab(page, "participants");
  await page.getByRole("textbox", { name: "Avatar da mesa de Jogador A", exact: true }).fill("/tests/users/avatar-gm.webp");
  await page.getByRole("button", { name: "Salvar mudanças", exact: true }).click();
  await page.waitForFunction(() => fixture.config().audio === "vdo");
  assert.equal((await page.evaluate(() => fixture.config())).quality, "economy");
  assert.equal((await page.evaluate(() => fixture.config())).audioFilters.preset, "enhanced");
  assert.equal((await page.evaluate(() => fixture.config())).roomLayout, "compact");
  await worldTab(page, "general");
  assert.equal(await page.getByRole("combobox", { name: "roomLayout", exact: true }).inputValue(), "compact");
  await worldTab(page, "participants");
  await page.waitForFunction(() => {
    const input = document.querySelector('input[aria-label="Link de entrada no navegador de Jogador A"]');
    if (!input?.value) return false;
    const url = new URL(input.value);
    return url.searchParams.get("denoise") === "1" && url.searchParams.get("noisegate") === "1";
  });
  const updatedJoin = new URL(await page.getByRole("textbox", { name: "Link de entrada no navegador de Jogador A" }).inputValue());
  assert.equal(updatedJoin.searchParams.get("push"), "slot_a", "Link externo preserva Stream ID");
  assert.equal(updatedJoin.searchParams.get("label"), "Jogador A");
  assert.equal(updatedJoin.searchParams.has("noaudio"), false, "Link externo segue áudio VDO configurado");
  assert.equal(updatedJoin.searchParams.get("denoise"), "1");
  assert.equal(updatedJoin.searchParams.get("noisegate"), "1");
  assert.equal(updatedJoin.searchParams.get("lowcut"), "100");
  assert.ok(updatedJoin.href.length <= 6900);
  assert.equal(updatedJoin.searchParams.has("avatar"), false, "Entrada curta mantém o avatar opcional fora da URL");
  assert.equal(updatedJoin.searchParams.has("base64css"), true);
  assert.ok(updatedJoin.href.length < 1800);
  await page.waitForFunction(() => {
    const btn = document.querySelector('[aria-label="Copiar link completo de entrada de Jogador A"]');
    return btn && !btn.disabled;
  });
  assert.equal(await page.getByRole("button", { name: "Copiar link completo de entrada de Jogador A" }).isEnabled(), true,
    "Entrada completa continua disponível com avatar e estilos personalizados");
  const obsDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar links OBS", exact: true }).click();
  const downloadedLinks = await obsDownload;
  const exportedLinks = JSON.parse(await readFile(await downloadedLinks.path(), "utf8"));
  assert.equal(exportedLinks.sources.length, 3);
  assert.equal(exportedLinks.sources.find(source => source.userId === "p1").streamId, "slot_a");
  assert.equal(new URL(exportedLinks.sources[0].url).searchParams.has("maxframerate"), false);
  for (const source of exportedLinks.sources) {
    assert.equal(new URL(source.url).searchParams.has("cover"), false);
    assert.equal(new URL(source.url).searchParams.has("structure"), false);
  }
  await page.screenshot({ path: path.join(screenshotDirectory, "world-obs-desktop.png") });
  await page.evaluate(async () => { const { WorldConfig } = await import("/src/world-config.js"); WorldConfig.instance.setPosition({ width: 420 }); });
  assert.equal(await page.locator(".rpgup-config-form thead").isVisible(), false, "Tabela vira lista ao estreitar a janela mesmo em um monitor largo");
  await worldTab(page, "general");
  assert.equal(await page.locator(".rpgup-grid").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length), 1);
  await worldTab(page, "participants");
  await page.screenshot({ path: path.join(screenshotDirectory, "world-obs-narrow-window.png") });
  await page.evaluate(async () => { const { WorldConfig } = await import("/src/world-config.js"); WorldConfig.instance.setPosition({ width: 920 }); });
  const appliedURL = await page.locator("iframe").getAttribute("src");
  assert.equal(new URL(appliedURL).searchParams.has("vdo"), false);
  assert.ok(new URL(appliedURL).searchParams.get("avatar").startsWith("data:image/webp;base64,"));
  assert.equal(new URL(appliedURL).searchParams.has("mobile"), false);
  assert.equal(await page.evaluate(async () => (await fixture.dock()).prefs.avatarURL), "https://images.example/avatar.webp");
  await page.evaluate(() => fixture.closeConfig());
  await dockTab(page, "connect");
  await page.getByRole("button", { name: "Aplicar / reconectar", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("iframe").allow.includes("microphone"));
  const director = new URL(await page.locator("iframe").getAttribute("src"));
  assert.equal(director.searchParams.get("director"), "FixtureRoom123");
  assert.equal(director.searchParams.get("push"), "slot_gm");
  assert.ok(director.searchParams.has("previewmode"));
  assert.equal(director.searchParams.get("roombitrate"), "200");
  assert.equal(director.searchParams.get("maxframerate"), "20");
  assert.equal(director.searchParams.get("cover"), "");
  assert.equal(director.searchParams.get("showlabels"), "rounded");
  assert.equal(director.searchParams.get("meterstyle"), "2", "Use official VDO speaker outline");
  assert.equal(director.searchParams.get("denoise"), "1");
  assert.equal(director.searchParams.get("echocancellation"), "1");
  assert.equal(director.searchParams.get("autogain"), "1");
  assert.equal(director.searchParams.get("noisegate"), "1");
  assert.ok(decodeURIComponent(atob(director.searchParams.get("base64css"))).includes("--rpgup-outline:"));
  assert.ok(director.href.length <= 6900);
  assert.equal(director.searchParams.has("structure"), false);
  await page.evaluate(() => { globalThis.layoutFrame = document.querySelector("iframe"); });
  const layoutLoads = navigations;
  await dockTab(page, "window");
  for (const dock of ["left", "right", "top", "bottom", "floating"]) {
    await page.getByRole("combobox", { name: "Posição do dock", exact: true }).selectOption(dock);
    assert.equal(await page.locator("iframe").getAttribute("src"), director.href);
    assert.equal(await page.evaluate(() => layoutFrame === document.querySelector("iframe")), true);
    assert.equal(await page.locator("iframe").count(), 1);
  }
  assert.equal(navigations, layoutLoads, "Reposicionar com cover não cria/navega iframe");
  assert.equal(await page.evaluate(() => notices.filter(notice => notice.value.includes("Toggle Director Vision")).length), 1);
  await page.evaluate(async () => { await (await fixture.dock()).close(); await fixture.menu("openDock"); });
  await page.waitForFunction(() => document.querySelector("iframe"));
  assert.equal(await page.locator("iframe").count(), 1);
  await page.reload();
  await page.waitForFunction(() => globalThis.fixtureReady && document.querySelector("iframe"));
  assert.equal(await page.locator("#rpgup-vdo-world-config").count(), 0);
  await openSettings(page);
  await dockTab(page, "window");
  assert.equal(await page.getByRole("combobox", { name: "Posição do dock", exact: true }).inputValue(), "floating");
  assert.equal(await page.locator("iframe").evaluate(node => node.style.transform), "scale(0.8)");
  assert.equal((await page.evaluate(() => fixture.config())).roomLayout, "compact", "Layout da Room persiste após reload");
  await dockTab(page, "avatar");
  assert.equal(await page.getByRole("combobox", { name: "Placeholder", exact: true }).inputValue(), "custom");
  assert.equal(await page.getByRole("textbox", { name: "URL do placeholder", exact: true }).inputValue(), "https://images.example/avatar.webp");
  assert.ok(new URL(await page.locator("iframe").getAttribute("src")).searchParams.get("avatar").startsWith("data:image/webp;base64,"));
  assert.deepEqual(errors, []);
  console.log("GM: singleton, cinco posições, iframe preservado, rejoin, persistência e painel OBS: OK.");

  const guest = await context.newPage();
  const guestErrors = [];
  guest.on("pageerror", error => guestErrors.push(error.message));
  await guest.goto(base + "/tests/harness.html?user=p1");
  await guest.waitForFunction(() => globalThis.fixtureReady && document.querySelector("iframe"));
  await openSettings(guest);
  assert.equal(await guest.locator("#rpgup-world-tab-general").count(), 0, "Jogador não recebe configuração de Room");
  assert.equal(await guest.locator("#rpgup-world-tab-participants").count(), 0, "Jogador não recebe links e slots");
  assert.equal(await guest.locator("#rpgup-world-tab-connect").count(), 1);
  assert.equal(await guest.locator(".rpgup-global-reconnect button").count(), 1,
    "Players have a persistent reconnect button in the same native window");
  assert.equal(new URL(await guest.locator("iframe").getAttribute("src")).searchParams.get("push"), "slot_a");
  assert.ok(new URL(await guest.locator("iframe").getAttribute("src")).searchParams.get("avatar").startsWith("data:image/"));
  assert.equal(await guest.locator('[name="Self-preview"]').count(), 0);
  await guest.evaluate(() => fixture.menu("worldConfig"));
  assert.equal(await guest.locator("#rpgup-world-tab-general").count(), 0, "Menu de opções não concede permissões de GM");
  assert.deepEqual(guestErrors, []);
  console.log("Jogador: slot automático, preferências separadas e configuração GM negada: OK.");

  // Isolated alternate entry test: normal links remain untouched, and the
  // original iframe receives only explicit camera API commands after joining.
  const optionalGuest = await context.newPage();
  await optionalGuest.goto(base + "/tests/harness.html?user=p1");
  await optionalGuest.waitForFunction(() => globalThis.fixtureReady && document.querySelector("iframe"));
  const normalURL = await optionalGuest.locator("iframe").getAttribute("src");
  assert.equal(new URL(normalURL).searchParams.has("vdo"), false);
  await optionalGuest.getByRole("button", { name: "Entrar sem câmera", exact: true }).click();
  assert.equal(new URL(await optionalGuest.locator("iframe").getAttribute("src")).searchParams.get("vdo"), "0");
  await optionalGuest.getByRole("button", { name: "Voltar", exact: true }).click();
  assert.equal(await optionalGuest.locator("iframe").getAttribute("src"), normalURL);
  await optionalGuest.getByRole("button", { name: "Entrar sem câmera", exact: true }).click();
  await optionalGuest.locator("iframe").contentFrame().locator("#join-fixture").click();
  await optionalGuest.getByRole("button", { name: "Ligar câmera", exact: true }).click();
  await optionalGuest.getByRole("combobox", { name: "Escolher câmera" }).selectOption("1");
  await optionalGuest.getByRole("button", { name: "Ligar", exact: true }).click();
  await optionalGuest.locator("iframe").contentFrame().locator('body[data-camera-index="1"]').waitFor();
  assert.equal(await optionalGuest.locator(".rpgup-entry-bar [role=status]").isVisible(), false, "No permanent camera confirmation text");
  assert.equal(await optionalGuest.locator(".rpgup-camera-compact > span").isVisible(), false, "Icon only, with accessible name");
  assert.ok((await optionalGuest.locator(".rpgup-entry-bar").boundingBox()).height <= 32, "Compact joined toolbar");
  assert.equal(new URL(await optionalGuest.locator("iframe").getAttribute("src")).searchParams.get("vdo"), "0");
  await optionalGuest.close();
  console.log("Entrada sem câmera: escolha explícita, voltar, seleção de dispositivo e comando no mesmo iframe: OK.");

  // Connected clients receive world Setting changes. A player without an assigned
  // stream waits; the GM generates and saves, and the player opens automatically.
  await page.evaluate(() => fixture.setConfig({ ...fixture.config(), slots: { gm1: "slot_gm" } }));
  await guest.reload();
  await guest.waitForFunction(() => globalThis.fixtureReady);
  assert.equal(await guest.locator("iframe").count(), 0);
  assert.match(await guest.locator(".rpgup-connection-alert").innerText(), /GM ainda não associou/);
  await page.evaluate(() => fixture.menu("worldConfig"));
  await worldTab(page, "participants");
  await page.getByRole("button", { name: "Criar IDs faltantes", exact: true }).click();
  await page.waitForFunction(() => fixture.config().slots.p1 && fixture.config().slots.p2);
  const generated = await page.evaluate(() => fixture.config().slots);
  await guest.waitForFunction(() => document.querySelector("iframe"));
  assert.equal(new URL(await guest.locator("iframe").getAttribute("src")).searchParams.get("push"), generated.p1);
  await page.getByRole("button", { name: "Criar IDs faltantes", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => fixture.config().slots), generated);
  await page.getByRole("textbox", { name: "Stream ID de Jogador A", exact: true }).fill("player_custom");
  await page.evaluate(() => fixture.menu("worldConfig"));
  assert.equal(await page.getByRole("textbox", { name: "Stream ID de Jogador A", exact: true }).inputValue(), "player_custom", "Rerender/reabrir o mesmo menu conserva o rascunho");
  assert.equal(await page.locator(".rpgup-config-form").count(), 1);
  // Click the dock behind the config frame to reproduce apply while editing.
  await page.evaluate(() => Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Aplicar / reconectar").click());
  await page.waitForFunction(() => fixture.config().slots.p1 === "player_custom");
  await page.evaluate(() => fixture.closeConfig());
  await dockTab(page, "connect");
  await page.getByRole("button", { name: "Aplicar / reconectar", exact: true }).click();
  assert.equal((await page.evaluate(() => fixture.config().slots)).p2, generated.p2, "Reconnect nunca recria slots");
  await openSettings(guest);
  await guest.getByRole("button", { name: "Aplicar / reconectar", exact: true }).click();
  await guest.waitForFunction(() => new URL(document.querySelector("iframe").src).searchParams.get("push") === "player_custom");
  await guest.reload();
  await guest.waitForFunction(() => globalThis.fixtureReady && document.querySelector("iframe"));
  assert.equal(new URL(await guest.locator("iframe").getAttribute("src")).searchParams.get("push"), "player_custom");
  console.log("Regressão: gerar/salvar sincroniza GM e jogador; rascunho sobrevive; reconectar/recarregar preserva IDs: OK.");

  await page.evaluate(() => fixture.menu("worldConfig"));
  await worldTab(page, "participants");
  await page.getByRole("textbox", { name: "Stream ID de Jogador B", exact: true }).fill("unsaved_b");
  await page.evaluate(() => fixture.setConfig({ ...fixture.config(), roomId: "OtherGMRoom" }));
  await page.getByRole("button", { name: "Salvar mudanças", exact: true }).click();
  await page.waitForFunction(() => notices.some(notice => notice.value.includes("Outro GM")));
  assert.equal((await page.evaluate(() => fixture.config().slots)).p2, generated.p2);
  assert.equal(await page.getByRole("textbox", { name: "Stream ID de Jogador B", exact: true }).inputValue(), "unsaved_b");
  await page.evaluate(() => fixture.closeConfig());
  await page.evaluate(() => fixture.menu("worldConfig"));
  await worldTab(page, "participants");
  await page.getByRole("textbox", { name: "Stream ID de Jogador B", exact: true }).fill("");
  await page.evaluate(() => { fixture.failSave = true; });
  await page.getByRole("button", { name: "Criar IDs faltantes", exact: true }).click();
  await page.waitForFunction(() => notices.some(notice => notice.value.includes("gravação recusada")));
  assert.equal((await page.evaluate(() => fixture.config().slots)).p2, generated.p2);
  assert.match(await page.locator(".rpgup-config-form .rpgup-save-status").innerText(), /Não salvo/);
  await page.evaluate(() => { fixture.failSave = false; return fixture.closeConfig(); });
  console.log("Conflito entre GMs e gravação recusada: sem falso sucesso nem perda do rascunho: OK.");

  await page.evaluate(() => fixture.menu("worldConfig"));
  await worldTab(page, "participants");
  await page.getByRole("textbox", { name: "Stream ID de Jogador B", exact: true }).fill("membership_draft");
  await page.evaluate(() => {
    const user = { id: "replacement", name: "Jogador criado depois", isGM: false };
    game.users.push(user);
    Hooks.callAll("createUser", user);
  });
  await page.getByRole("textbox", { name: "Stream ID de Jogador criado depois", exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Stream ID de Jogador B", exact: true }).inputValue(), "membership_draft");
  await page.getByRole("button", { name: "Criar IDs faltantes", exact: true }).click();
  await page.waitForFunction(() => fixture.config().slots.replacement && fixture.config().slots.p2 === "membership_draft");
  await page.evaluate(() => fixture.closeConfig());
  console.log("Usuário criado com painel aberto: lista atualizada, rascunho preservado e slot salvo: OK.");

  await dockTab(page, "avatar");
  await page.getByRole("textbox", { name: "URL do placeholder", exact: true }).fill(base + "/missing-avatar.svg");
  await dockTab(page, "connect");
  await page.getByRole("button", { name: "Aplicar / reconectar", exact: true }).click();
  await page.waitForFunction(() => notices.some(notice => notice.value.includes("HTTP 404")));
  assert.equal(new URL(await page.locator("iframe").getAttribute("src")).searchParams.get("avatar"), "default");
  assert.ok(await page.evaluate(() => notices.some(notice => notice.value.includes("Placeholder personalizado não aplicado"))));
  await dockTab(page, "avatar");
  await page.getByRole("textbox", { name: "URL do placeholder", exact: true }).fill("file:///invalid-avatar.svg");
  await dockTab(page, "connect");
  await page.getByRole("button", { name: "Aplicar / reconectar", exact: true }).click();
  await page.waitForFunction(() => notices.some(notice => notice.value.includes("use uma imagem por URL HTTP/HTTPS")));
  assert.equal(new URL(await page.locator("iframe").getAttribute("src")).searchParams.get("avatar"), "default");
  await dockTab(page, "avatar");
  await page.getByRole("combobox", { name: "Placeholder", exact: true }).selectOption("foundry");
  await dockTab(page, "connect");
  await page.getByRole("button", { name: "Aplicar / reconectar", exact: true }).click();
  await page.waitForFunction(() => new URL(document.querySelector("iframe").src).searchParams.get("avatar")?.startsWith("data:image/"));
  const foundryImage = new URL(await page.locator("iframe").getAttribute("src")).searchParams.get("avatar");
  assert.ok(foundryImage.startsWith("data:image/webp;base64,"));
  assert.ok((await page.locator("iframe").getAttribute("src")).length <= 6900, "Reconnect avatar respects nginx URL limit");
  await page.reload();
  await page.waitForFunction(() => globalThis.fixtureReady && document.querySelector("iframe"));
  assert.ok(new URL(await page.locator("iframe").getAttribute("src")).searchParams.get("avatar")?.startsWith("data:image/webp;base64,"), "Avatar is regenerated after reload within current URL budget");
  assert.ok((await page.locator("iframe").getAttribute("src")).length <= 6900, "Reloaded room must not generate 414");
  assert.equal(await page.locator("#rpgup-vdo-world-config").count(), 0);
  assert.equal(await page.locator(".rpgup-director-help").isVisible(), false);
  console.log("Avatar Foundry sem CORS: miniatura aplicada e reaplicada após reload; erro de imagem tem aviso explícito: OK.");

  const autoPage = await context.newPage();
  await autoPage.goto(base + "/tests/harness.html?user=p2");
  await autoPage.waitForFunction(() => globalThis.fixtureReady && document.querySelector("iframe"));
  await openSettings(autoPage);
  await dockTab(autoPage, "window");
  await autoPage.getByRole("checkbox").uncheck();
  await autoPage.evaluate(async () => { await (await fixture.dock())._persist(); });
  await autoPage.reload();
  await autoPage.waitForFunction(() => globalThis.fixtureReady);
  assert.equal(await autoPage.locator("#rpgup-vdo-room").count(), 0);
  await autoPage.evaluate(() => fixture.menu("openDock"));
  await autoPage.waitForFunction(() => document.querySelector("iframe"));
  console.log("Abrir ao entrar: desmarcar impede abertura no próximo login; menu reabre manualmente: OK.");

  // Native Foundry module menus replace all injected right-sidebar buttons.
  await autoPage.evaluate(async () => {
    await (await fixture.dock()).close();
    await game.modules.get("rpgup-vdo-ninja").api.toggleDock();
  });
  await autoPage.waitForFunction(() => document.querySelector("iframe"));
  await autoPage.evaluate(() => game.modules.get("rpgup-vdo-ninja").api.toggleDock());
  await autoPage.waitForFunction(() => !document.querySelector("#rpgup-vdo-room"));
  assert.equal(await autoPage.locator("iframe").count(), 0);
  await autoPage.evaluate(() => fixture.menu("worldConfig"));
  assert.equal(await autoPage.locator("#rpgup-vdo-world-config").isVisible(), true,
    "Native Foundry module settings menu opens the complete configuration window");
  assert.equal(await autoPage.locator("iframe").count(), 0,
    "Opening module settings does not start a camera connection");
  await autoPage.evaluate(() => game.modules.get("rpgup-vdo-ninja").api.toggleOptions());
  await autoPage.waitForFunction(() => !document.querySelector("#rpgup-vdo-world-config"));
  await autoPage.evaluate(() => game.modules.get("rpgup-vdo-ninja").api.toggleDock());
  await autoPage.waitForFunction(() => document.querySelector("iframe"));
  assert.equal(await autoPage.locator("iframe").count(), 1);
  console.log("Native settings menu and camera toggle: OK.");

  // Closing during image preparation must cancel the old connection, while an
  // immediate reopen can start its own image fetch and create exactly one frame.
  let heldAvatar;
  await autoPage.route(base + "/delayed-avatar.svg", route => {
    if (!heldAvatar) { heldAvatar = route; return; }
    return route.fulfill({ contentType: "image/svg+xml", body: avatarSVG });
  });
  const firstAvatarRequest = autoPage.waitForRequest(base + "/delayed-avatar.svg");
  await autoPage.evaluate(async () => {
    await (await fixture.dock()).close();
    game.user.avatar = "/delayed-avatar.svg";
    await fixture.menu("openDock");
  });
  await firstAvatarRequest;
  assert.equal(await autoPage.locator("iframe").count(), 0);
  await autoPage.evaluate(async () => { await (await fixture.dock()).close(); await fixture.menu("openDock"); });
  await autoPage.waitForFunction(() => document.querySelector("iframe"));
  assert.equal(await autoPage.locator("iframe").count(), 1);
  assert.ok(new URL(await autoPage.locator("iframe").getAttribute("src")).searchParams.get("avatar").startsWith("data:image/"));
  await heldAvatar.abort().catch(() => {});
  console.log("Avatar pendente: fechar cancela; reabrir imediatamente cria somente uma sala: OK.");

  for (const viewport of [{ width: 900, height: 650 }, { width: 390, height: 640 }, { width: 360, height: 280 }]) {
    await page.setViewportSize(viewport);
    // ResizeObserver updates the scaled iframe on the next render frame.
    const settled = await page.waitForFunction(() => {
      const host = document.querySelector(".rpgup-frame-host")?.getBoundingClientRect();
      const frame = document.querySelector(".rpgup-frame-host iframe")?.getBoundingClientRect();
      return Boolean(host && frame && host.height > 50 && host.width > 0 &&
        Math.abs(host.width - frame.width) <= 1 &&
        Math.abs(host.height - frame.height) <= 1);
    }, null, { timeout: 2000 }).then(() => true, () => false);
    const host = await page.locator(".rpgup-frame-host").boundingBox();
    const frame = await page.locator("iframe").boundingBox();
    assert.ok(host.height > 50 && host.width > 0, "A sala continua visível em janela pequena");
    assert.ok(settled, "Zoom preenche o espaço disponível após resize: " +
      JSON.stringify({ viewport, host, frame, deltaWidth: host.width - frame.width, deltaHeight: host.height - frame.height }));
  }
  await page.setViewportSize({ width: 390, height: 640 });
  await openSettings(page);
  await page.screenshot({ path: path.join(screenshotDirectory, "unified-settings-mobile.png") });
  await page.evaluate(() => fixture.menu("worldConfig"));
  await page.screenshot({ path: path.join(screenshotDirectory, "world-obs-mobile.png") });
  const panelOverflow = await page.locator(".rpgup-config-form").evaluate(form => ({
    overflow: form.scrollWidth > form.clientWidth + 2,
    scrollWidth: form.scrollWidth,
    clientWidth: form.clientWidth,
    formRect: form.getBoundingClientRect().toJSON(),
    children: Array.from(form.children).map(el => ({
      tag: el.tagName, className: el.className, id: el.id,
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
      rect: el.getBoundingClientRect().toJSON()
    })),
    overflowing: Array.from(form.querySelectorAll("*")).filter(el =>
      el.scrollWidth > el.clientWidth + 2 &&
      !["auto", "scroll", "hidden", "clip"].includes(getComputedStyle(el).overflowX)
    ).slice(0, 15).map(el => ({
      tag: el.tagName, className: el.className, id: el.id,
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
      rect: el.getBoundingClientRect().toJSON()
    }))
  }));
  assert.equal(panelOverflow.overflow, false, `Painel GM fica legível em viewport estreita: ${JSON.stringify(panelOverflow)}`);
  await page.evaluate(() => fixture.closeConfig());
  await page.evaluate(async () => {
    game.world = { title: "Crônicas de Artraga" };
    await fixture.setConfig({ ...fixture.config(), roomId: "" });
    await fixture.menu("worldConfig");
  });
  await worldTab(page, "general");
  assert.equal(await page.locator('input[name="roomId"]').inputValue(), "CronicasdeArtraga", "Room vazia sugere nome do mundo");
  assert.equal((await page.evaluate(() => fixture.config())).roomId, "", "Sugestão não altera configuração sem salvar");
  await page.evaluate(() => fixture.closeConfig());
  assert.deepEqual(errors, []);
  assert.deepEqual(guestErrors, []);
  await page.evaluate(async () => { await (await fixture.dock()).close(); });
  assert.equal(await page.locator("body").evaluate(node => node.classList.contains("rpgup-vdo-docked")), false);
  assert.equal(await page.locator("body").evaluate(node => node.style.getPropertyValue("--rpgup-vdo-left")), "");
  console.log("Janela única, separação GM/jogador, posição, zoom, avatar, iframe e resize: OK.");

  // Confirm the official Scene Controls registration (Foundry v13/v14).
  // No right sidebar manipulation or fake data-tab is permitted.
  const controlsContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  await controlsContext.route("https://vdo.ninja/**", route =>
    route.fulfill({ contentType: "text/html", body: "<p>VDO fixture</p>" }));
  const controlsPage = await controlsContext.newPage();
  const controlsErrors = [];
  controlsPage.on("pageerror", error => controlsErrors.push(error.message));
  await controlsPage.goto(base + "/tests/harness.html");
  await controlsPage.waitForFunction(() => globalThis.fixtureReady);
  const toolMetadata = await controlsPage.evaluate(() => {
    globalThis.sceneControlSpec = {
      tokens: { tools: { select: { name: "select", order: 1 } } },
      drawings: { tools: {} }
    };
    Hooks.callAll("getSceneControlButtons", sceneControlSpec);
    return {
      cameras: sceneControlSpec.tokens.tools["rpgup-vdo-cameras"],
      vdo: sceneControlSpec.tokens.tools["rpgup-vdo-options"],
      collapse: sceneControlSpec.tokens.tools["rpgup-vdo-collapse"],
      toolCount: Object.keys(sceneControlSpec.tokens.tools).length,
      drawingsUnchanged: Object.keys(sceneControlSpec.drawings.tools).length
    };
  });
  assert.equal(toolMetadata.cameras.name, "rpgup-vdo-cameras");
  assert.equal(toolMetadata.cameras.title, "Abrir / recolher / restaurar dock VDO.Ninja");
  assert.equal(toolMetadata.cameras.icon, "fa-solid fa-video");
  assert.equal(toolMetadata.cameras.button, true);
  assert.equal(toolMetadata.cameras.visible, true);
  assert.equal(toolMetadata.vdo.name, "rpgup-vdo-options");
  assert.equal(toolMetadata.vdo.icon, "rpgup-camera-gear-icon");
  assert.equal(toolMetadata.vdo.button, true);
  assert.equal(toolMetadata.vdo.visible, true);
  assert.equal(toolMetadata.toolCount, 3, "Only camera toggle and settings controls are added to the Token palette");
  assert.equal(toolMetadata.collapse, undefined, "The separate collapse button must not be registered");
  assert.equal(toolMetadata.drawingsUnchanged, 0);
  const settingsIcon = await controlsPage.evaluate(() => {
    const host = document.createElement("div");
    const node = document.createElement("i");
    node.className = "rpgup-camera-gear-icon";
    host.append(node);
    document.body.append(host);
    const style = getComputedStyle(node);
    const result = { display: style.display, width: style.width, height: style.height, mask: style.maskImage };
    host.remove();
    return result;
  });
  assert.equal(settingsIcon.display, "inline-block");
  assert.ok(Number.parseFloat(settingsIcon.width) > 0 && Number.parseFloat(settingsIcon.height) > 0);
  assert.ok(settingsIcon.mask.includes("camera-settings.svg"));
  const settingsIconAsset = await controlsPage.request.get(`${base}/assets/camera-settings.svg`);
  assert.equal(settingsIconAsset.status(), 200, "The single camera-and-gear SVG is packaged as a module asset");
  assert.equal(await controlsPage.locator(".rpgup-hud-tab, .rpgup-sidebar-pane").count(), 0,
    "Never attach an unauthorized tab or pane to Foundry's right sidebar");

  // The left scene control opens only the native ApplicationV2 settings window,
  // with the original buttons responding on the very first click.
  await controlsPage.evaluate(() =>
    sceneControlSpec.tokens.tools["rpgup-vdo-options"].onChange());
  await controlsPage.locator("#rpgup-vdo-world-config").waitFor({ state: "visible" });
  const applyAnywhere = controlsPage.getByRole("button", { name: "Aplicar alterações e reconectar VDO" });
  assert.equal(await applyAnywhere.count(), 1, "One persistent Apply / reconnect in native settings");
  assert.equal(await controlsPage.locator("iframe").count(), 1, "Opening settings must not duplicate VDO iframe");
  await controlsPage.getByRole("button", { name: "Minha câmera", exact: true }).click();
  await controlsPage.getByRole("tab", { name: "Janela", exact: true }).click();
  assert.equal(await controlsPage.getByRole("combobox", { name: "Exibição das câmeras" }).isVisible(), true,
    "Personal camera settings work without switching right-sidebar tabs");
  assert.equal(await applyAnywhere.isVisible(), true, "Apply is visible on personal Window tab");
  await controlsPage.getByRole("tab", { name: "Avatar", exact: true }).click();
  assert.equal(await applyAnywhere.isVisible(), true, "Apply is visible on personal Avatar tab");
  await controlsPage.getByRole("button", { name: "Mesa", exact: true }).click();
  await controlsPage.getByRole("tab", { name: "Sala", exact: true }).click();
  assert.equal(await controlsPage.locator('input[name="roomId"]').isVisible(), true);
  assert.equal(await applyAnywhere.isVisible(), true, "Apply is visible on GM Room tab");
  await applyAnywhere.click();
  await controlsPage.waitForFunction(() =>
    document.querySelector("#rpgup-vdo-world-config .rpgup-global-reconnect-status")?.textContent.length > 0);
  assert.match(await controlsPage.locator(".rpgup-global-reconnect-status").innerText(), /Reconexão|Aplicando/i);
  await controlsPage.evaluate(() => game.modules.get("rpgup-vdo-ninja").api.toggleOptions());
  await controlsPage.waitForFunction(() => !document.querySelector("#rpgup-vdo-world-config"));

  // The camera icon opens a closed dock and never opens settings.
  await controlsPage.evaluate(async () => {
    await (await fixture.dock()).close();
    sceneControlSpec.tokens.tools["rpgup-vdo-cameras"].onChange();
  });
  await controlsPage.waitForFunction(() => document.querySelector("#rpgup-vdo-room iframe"));
  assert.equal(await controlsPage.locator("#rpgup-vdo-room iframe").count(), 1);
  assert.equal(await controlsPage.locator("#rpgup-vdo-world-config").count(), 0);
  console.log("Camera Scene Control opens the VDO dock: OK.");

  // DAS Combat UI's Party lives under #interface and is fixed-positioned.
  // Its own place() runs only on DAS resize/render, so VDO must explicitly
  // re-evaluate placement when the dock visibility changes.
  await controlsPage.evaluate(() => {
    const party = document.createElement("section");
    party.id = "ddu-party";
    party.className = "ddu-party";
    party.textContent = "Personagens DAS";
    party.style.cssText = "position:fixed;top:50%;left:0;width:92px;height:240px;transform:translateY(-50%);z-index:30";
    document.querySelector("#interface").append(party);
    globalThis.dasPlaceCalls = 0;
    game.modules.set("darsh-dnd-ui", { active: true, api: {
      party: { element: party, place() {
        dasPlaceCalls++;
        party.style.left = "0px";
      } }
    } });
    game.modules.get("rpgup-vdo-ninja").api.dock()._layout();
  });
  await controlsPage.waitForFunction(() => {
    const a = document.querySelector("#rpgup-vdo-room")?.getBoundingClientRect();
    const b = document.querySelector("#ddu-party")?.getBoundingClientRect();
    return a && b && b.left >= a.right + 5;
  });
  assert.ok(await controlsPage.evaluate(() => dasPlaceCalls) > 0,
    "VDO should use DAS's public party.place() API");

  // End-to-end persistence: the camera control collapses without destroying/reloading the VDO iframe,
  // releases the Foundry canvas margin, and survives hard page reload.
  await controlsPage.evaluate(() => {
    globalThis.vdoFrameBeforeCollapse = document.querySelector("#rpgup-vdo-room iframe");
    globalThis.vdoSourceBeforeCollapse = vdoFrameBeforeCollapse.src;
    sceneControlSpec.tokens.tools["rpgup-vdo-cameras"].onChange();
  });
  await controlsPage.waitForFunction(() =>
    document.querySelector("#rpgup-vdo-room")?.classList.contains("rpgup-dock-collapsed") &&
    game.user.getFlag("rpgup-vdo-ninja", "preferences")?.collapsed === true);
  assert.equal(await controlsPage.evaluate(() =>
    document.querySelector("#rpgup-vdo-room iframe") === vdoFrameBeforeCollapse &&
    vdoFrameBeforeCollapse.src === vdoSourceBeforeCollapse), true,
    "Collapse must preserve the SAME live VDO browsing context and stream URL");
  assert.equal(await controlsPage.locator("#rpgup-vdo-room").evaluate(el =>
    getComputedStyle(el).visibility), "hidden");
  assert.equal(await controlsPage.locator("body").evaluate(el =>
    el.classList.contains("rpgup-vdo-docked")), false,
    "Collapsed side dock must release the main Foundry interface space");
  await controlsPage.waitForFunction(() =>
    document.querySelector("#ddu-party")?.getBoundingClientRect().left < 4);

  // The same camera icon restores a persisted collapsed dock without replacing
  // the active iframe or losing the user's persistent preference state.
  await controlsPage.evaluate(() => sceneControlSpec.tokens.tools["rpgup-vdo-cameras"].onChange());
  await controlsPage.waitForFunction(() =>
    !document.querySelector("#rpgup-vdo-room")?.classList.contains("rpgup-dock-collapsed") &&
    game.user.getFlag("rpgup-vdo-ninja", "preferences")?.collapsed === false);
  assert.equal(await controlsPage.evaluate(() =>
    document.querySelector("#rpgup-vdo-room iframe") === vdoFrameBeforeCollapse &&
    vdoFrameBeforeCollapse.src === vdoSourceBeforeCollapse), true,
    "Camera control restores the same live VDO browsing context");
  await controlsPage.waitForFunction(() =>
    document.querySelector("#ddu-party")?.getBoundingClientRect().left >=
    document.querySelector("#rpgup-vdo-room").getBoundingClientRect().right + 5);
  await controlsPage.evaluate(() => sceneControlSpec.tokens.tools["rpgup-vdo-cameras"].onChange());
  await controlsPage.waitForFunction(() =>
    document.querySelector("#rpgup-vdo-room")?.classList.contains("rpgup-dock-collapsed") &&
    game.user.getFlag("rpgup-vdo-ninja", "preferences")?.collapsed === true);
  await controlsPage.waitForFunction(() =>
    document.querySelector("#ddu-party")?.getBoundingClientRect().left < 4);
  assert.equal(await controlsPage.locator("#ddu-party").evaluate(el => el.style.translate), "",
    "Collapsing VDO restores DAS's original position instead of leaving the portraits suspended");

  await controlsPage.reload();
  await controlsPage.waitForFunction(() => globalThis.fixtureReady &&
    document.querySelector("#rpgup-vdo-room.rpgup-dock-collapsed iframe"));
  assert.equal(await controlsPage.evaluate(() => game.user.getFlag("rpgup-vdo-ninja", "preferences").collapsed), true,
    "Collapse must persist across browser refresh");
  assert.equal(await controlsPage.locator("body").evaluate(el =>
    el.classList.contains("rpgup-vdo-docked")), false);
  await controlsPage.evaluate(() => {
    globalThis.sceneControlSpec = { tokens: { tools: {} } };
    Hooks.callAll("getSceneControlButtons", sceneControlSpec);
    globalThis.vdoFrameBeforeExpand = document.querySelector("#rpgup-vdo-room iframe");
    sceneControlSpec.tokens.tools["rpgup-vdo-cameras"].onChange();
  });
  await controlsPage.waitForFunction(() =>
    !document.querySelector("#rpgup-vdo-room")?.classList.contains("rpgup-dock-collapsed") &&
    game.user.getFlag("rpgup-vdo-ninja", "preferences")?.collapsed === false);
  assert.equal(await controlsPage.evaluate(() =>
    document.querySelector("#rpgup-vdo-room iframe") === vdoFrameBeforeExpand), true,
    "Expand cannot reload the current VDO iframe");
  assert.equal(await controlsPage.locator("#rpgup-vdo-room").evaluate(el =>
    getComputedStyle(el).visibility), "visible");
  assert.equal(await controlsPage.locator("body").evaluate(el =>
    el.classList.contains("rpgup-vdo-docked")), true,
    "Expanded dock restores original Foundry canvas margin");
  // DAS may render after the Foundry refresh; reattach the public party
  // fixture without changing its own positioning logic.
  await controlsPage.waitForFunction(() => !document.querySelector("#ddu-party") ||
    document.querySelector("#ddu-party").getBoundingClientRect().left >=
    document.querySelector("#rpgup-vdo-room").getBoundingClientRect().right + 5);
  await controlsPage.reload();
  await controlsPage.waitForFunction(() => globalThis.fixtureReady &&
    document.querySelector("#rpgup-vdo-room iframe"));
  assert.equal(await controlsPage.locator("#rpgup-vdo-room").evaluate(el =>
    el.classList.contains("rpgup-dock-collapsed")), false,
    "Expanded state must also persist across browser refresh");
  assert.equal(await controlsPage.locator("body").evaluate(el =>
    el.classList.contains("rpgup-vdo-docked")), true);
  assert.deepEqual(controlsErrors, []);
  await controlsContext.close();
  console.log("Official left Scene Control and native settings window: OK.");

} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
