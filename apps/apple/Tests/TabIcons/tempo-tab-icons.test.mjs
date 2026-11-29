import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const resources = new URL("../../Resources/MainApp/", import.meta.url);
const commands = { M: 2, L: 2, Q: 4, C: 6, Z: 0 };
const icons = {
  inbox: ["note", "tray"],
  today: ["binding", "sheet", "fold", "day"],
  tools: ["upper-slider", "middle-slider", "lower-slider"],
  settings: ["teeth", "hub"],
};

const readIcon = icon => JSON.parse(readFileSync(new URL(`TempoTab-${icon}.json`, resources), "utf8"));

function topology(path, stroke) {
  const tokens = path.split(/\s+/);
  const verbs = [];
  const coordinates = [];
  const scale = 1.06;
  const radius = stroke * scale / 2;
  let i = 0;
  while (i < tokens.length) {
    const verb = tokens[i++];
    assert.ok(Object.hasOwn(commands, verb), `Invalid path verb: ${verb}`);
    verbs.push(verb);
    for (let c = 0; c < commands[verb]; c++) {
      const source = Number(tokens[i++]);
      const coordinate = 12 + (source - 12) * scale;
      // Bézier curves stay inside their control points' convex hull.
      assert.ok(coordinate >= radius && coordinate <= 24 - radius,
        `A control point or its stroke leaves the 24 pt artboard: ${coordinate}`);
      coordinates.push(coordinate);
    }
  }
  assert.equal(verbs[0], "M");
  return { verbs, coordinates };
}

for (const [icon, names] of Object.entries(icons)) {
  test(`${icon}: bundled parts morph without clipping or changing path topology`, () => {
    const clip = readIcon(icon);
    assert.deepEqual(clip.parts.map(p => p.name), names);
    assert.equal(clip.symbol, undefined, "All icons, including the gear, use the same vector renderer");
    assert.ok(clip.duration >= 0.45 && clip.duration <= 0.6);
    for (const part of clip.parts) {
      assert.equal(part.stroke, 1.75, "Every path shares one line weight");
      const rest = topology(part.rest, part.stroke);
      let last = 0;
      let travel = 0;
      for (const pose of part.poses ?? []) {
        assert.ok(pose.at > last && pose.at < 1, "Poses belong between the two shared rest frames");
        const path = topology(pose.path, part.stroke);
        assert.deepEqual(path.verbs, rest.verbs);
        travel = Math.max(travel, ...path.coordinates.map((c, i) => Math.abs(c - rest.coordinates[i])));
        last = pose.at;
      }
      if (["binding", "hub"].includes(part.name)) {
        assert.equal(part.poses, undefined, `${part.name} stays in its resting pose`);
      } else {
        assert.ok(travel >= 1, `${part.name} must have a visible path excursion`);
      }
    }
  });
}

test("settings: only the outer ring turns, preserving the profile of every tooth", () => {
  const [ring] = readIcon("settings").parts;
  const rest = topology(ring.rest, ring.stroke).coordinates.map(n => n - 12);
  assert.equal(ring.poses.length, 2);
  for (const [index, pose] of ring.poses.entries()) {
    const actual = topology(pose.path, ring.stroke).coordinates.map(n => n - 12);
    const radians = [22, -4][index] * Math.PI / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    for (let i = 0; i < rest.length; i += 2) {
      assert.ok(Math.abs(actual[i] - (rest[i] * cos - rest[i + 1] * sin)) < 0.01);
      assert.ok(Math.abs(actual[i + 1] - (rest[i] * sin + rest[i + 1] * cos)) < 0.01);
    }
  }
});
