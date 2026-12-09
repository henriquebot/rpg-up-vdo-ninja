import test from "node:test";
import assert from "node:assert/strict";
import { normalizePrefs } from "../src/config.js";
import { participantURL, soloURL } from "../src/urls.js";
import { DOCK_PRESENTATIONS, presentationCSS } from "../src/presentation.js";
import { readFile } from "node:fs/promises";

const gm = { id: "gm", name: "Mestre", isGM: true, avatar: "" };
const world = { roomId: "RoomBeta001", extraQuery: "", audio: "vdo", directorUserId: "", slots: { gm: "slot_master" } };

const decodeCSS = source => {
  const encoded = new URL(source).searchParams.get("base64css");
  return encoded ? decodeURIComponent(atob(encoded)) : "";
};

test("original é padrão por jogador, sempre reversível", () => {
  assert.deepEqual(Object.keys(DOCK_PRESENTATIONS), ["native", "minimal", "adaptive"]);
  assert.equal(normalizePrefs({}).presentation, "adaptive");
  assert.equal(normalizePrefs({ schemaVersion: 3, presentation: "native" }).presentation, "adaptive", "Migrates saved old defaults for existing players");
  assert.equal(normalizePrefs({ schemaVersion: 4, presentation: "native" }).presentation, "native", "Respects explicit opt-out after migration");
  assert.equal(normalizePrefs({ schemaVersion: 3, presentation: "minimal" }).presentation, "minimal", "Preserves deliberate minimal header");
  assert.equal(normalizePrefs({ presentation: "invalid" }).presentation, "adaptive");
  assert.equal(normalizePrefs({ presentation: "adaptive" }).presentation, "adaptive");
  assert.equal(presentationCSS("native"), "");
  assert.throws(() => presentationCSS("invalid"), /inválida/);
});

test("cabeçalho compacto carrega CSS externo sem apagar controles", async () => {
  const native = new URL(participantURL(world, gm, { schemaVersion: 4, avatar: "none", presentation: "native" }, [gm]));
  const minimal = new URL(participantURL(world, gm, { avatar: "none", presentation: "minimal" }, [gm]));
  assert.match(minimal.searchParams.get("css"), /vdo-style-minimal\.css/);
  assert.notEqual(minimal.searchParams.get("css"), native.searchParams.get("css"));
  const css = await readFile(new URL("../styles/vdo-style-minimal.css", import.meta.url), "utf8");
  assert.match(css, /#logoname/);
  assert.match(css, /#head2/);
  assert.match(css, /#head5/);
  assert.doesNotMatch(css, /#controlButtons|#mutebutton|#hangupbutton/);
});

test("adaptativo atinge filhos reais do mosaico e calcula altura no iframe", async () => {
  const css = presentationCSS("adaptive");
  assert.match(css, /#gridlayout/);
  assert.match(css, /#gridlayout>\.container_holder_video/);
  assert.match(css, /position:relative!important/);
  assert.match(css, /top:auto!important/);
  assert.match(css, /\.container_holder_video>\.holder/);
  assert.match(css, /100dvh/);
  assert.match(css, /grid-auto-rows:minmax\(0,1fr\)/);
  assert.match(css, /height:min\(max\(0px,calc\(100dvh - 88px\)\)/);
  assert.match(css, /gap:clamp\(/);
  assert.match(css, /100vw/);
  assert.match(css, /:has\(>:nth-child\(6\)\)/);
  assert.match(css, /--n:/);
  assert.match(css, /object-fit:contain/);
  assert.doesNotMatch(css, /#controlButtons|#mutebutton|#hangupbutton/);
  assert.equal(presentationCSS("adaptive", { director: true }), "");
  const external = await readFile(new URL("../styles/vdo-style-adaptive.css", import.meta.url), "utf8");
  assert.ok(external.includes(css), "External CDN CSS must match the tested inline rules");
});

test("URL nativa e exportações OBS preservadas, apresentações continuam individuais", () => {
  const native = participantURL(world, gm, { schemaVersion: 4, avatar: "none", presentation: "native" }, [gm]);
  for (const presentation of ["minimal", "adaptive"]) {
    const modified = participantURL(world, gm, { avatar: "none", presentation }, [gm]);
    assert.notEqual(modified, native, "O estilo deve estar presente já no carregamento VDO");
    assert.equal(new URL(modified).searchParams.get("push"), "slot_master");
    assert.ok(modified.length <= 6900);
  }
  const directorWorld = { ...world, directorUserId: "gm" };
  const originalDirector = participantURL(directorWorld, gm, { schemaVersion: 4, avatar: "none", presentation: "native" }, [gm]);
  const adaptiveDirector = participantURL(directorWorld, gm, { avatar: "none", presentation: "adaptive" }, [gm]);
  assert.equal(originalDirector, adaptiveDirector, "Director mantém interface oficial");
  const obs = soloURL(world, gm.id, [gm]);
  for (const key of ["base64css", "showheader", "push"]) assert.equal(new URL(obs).searchParams.has(key), false);
});

test("URLs lotadas não perdem identidade nem ultrapassam orçamento", () => {
  const extras = Array.from({ length: 22 }, (_, index) => ({
    id: `p${index}`, name: `Pessoa${index}`, color: "#aacc22"
  }));
  const slots = { ...world.slots };
  for (const user of extras) slots[user.id] = `slot_${user.id}`;
  const crowded = { ...world, slots };
  const url = participantURL(crowded, gm, { avatar: "none", presentation: "adaptive" }, [gm, ...extras]);
  assert.ok(url.length <= 6900);
  assert.equal(new URL(url).searchParams.get("push"), "slot_master");
  assert.match(new URL(url).searchParams.get("css"), /vdo-style-adaptive\.css/, "Layout permanece em CSS externo");
});
