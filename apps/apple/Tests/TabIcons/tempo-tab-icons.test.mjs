import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const resources = new URL("../../Resources/MainApp/", import.meta.url);
const commands = { M: 2, L: 2, Q: 4, C: 6, Z: 0 };
const icons = {
  inbox: ["box", "lid"],
  today: ["binding", "page", "check"],
  tools: ["upper-slider", "middle-slider", "lower-slider"],
  settings: ["hub"],
};

function topology(path, stroke) {
  const tokens = path.split(/\s+/);
  const verbs = [];
  let i = 0;
  while (i < tokens.length) {
    const verb = tokens[i++];
    assert.ok(Object.hasOwn(commands, verb), `Invalid path verb: ${verb}`);
    verbs.push(verb);
    for (let c = 0; c < commands[verb]; c++) {
      const source = Number(tokens[i++]);
      const scale = stroke === 0 ? 1 : 1.06;
      const coordinate = 12 + (source - 12) * scale;
      const radius = stroke * scale / 2;
      // Bézier curves stay inside their control points' convex hull.
      assert.ok(coordinate >= radius && coordinate <= 24 - radius,
        `A control point or its stroke leaves the 24 pt artboard: ${coordinate}`);
    }
  }
  assert.equal(verbs[0], "M");
  return verbs;
}

for (const [icon, names] of Object.entries(icons)) {
  test(`${icon}: bundled parts morph without clipping or changing path topology`, () => {
    const clip = JSON.parse(readFileSync(new URL(`TempoTab-${icon}.json`, resources), "utf8"));
    assert.deepEqual(clip.parts.map(p => p.name), names);
    assert.equal(clip.symbol, icon === "settings" ? "gearshape" : undefined);
    assert.ok(clip.duration >= 0.45 && clip.duration <= 0.6);
    for (const part of clip.parts) {
      const stroke = clip.symbol ? 0 : part.stroke;
      if (!clip.symbol) assert.equal(stroke, 2, "All custom paths share one line weight");
      const rest = topology(part.rest, stroke);
      let last = 0;
      for (const pose of part.poses ?? []) {
        assert.ok(pose.at > last && pose.at < 1, "Poses belong between the two shared rest frames");
        assert.deepEqual(topology(pose.path, stroke), rest);
        last = pose.at;
      }
      if (part.name !== "binding") {
        assert.ok(part.poses.some(p => p.path !== part.rest), "This part must have actual geometry changes");
      }
    }
  });
}
