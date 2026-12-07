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
// Parts that keep still while the rest of the icon moves.
const still = ["binding", "hub"];
const outline = 1.06;

const readIcon = icon => JSON.parse(readFileSync(new URL(`TempoTab-${icon}.json`, resources), "utf8"));

function parse(path) {
  const tokens = path.split(/\s+/);
  const verbs = [];
  const coordinates = [];
  let i = 0;
  while (i < tokens.length) {
    const verb = tokens[i++];
    assert.ok(Object.hasOwn(commands, verb), `Invalid path verb: ${verb}`);
    verbs.push(verb);
    for (let c = 0; c < commands[verb]; c++) {
      const value = Number(tokens[i++]);
      assert.ok(Number.isFinite(value), `Invalid coordinate in ${path}`);
      coordinates.push(value);
    }
  }
  assert.equal(verbs[0], "M");
  return { verbs, coordinates };
}

// The renderer in apps/apple/iOS/TempoTabBarMotion.swift, step for step.

const smooth = t => t * t * (3 - 2 * t);

function pathAt(part, progress) {
  const rest = parse(part.rest).coordinates;
  if (!(progress > 0 && progress < 1)) return rest;
  const frames = [[0, rest], ...(part.poses ?? []).map(p => [p.at, parse(p.path).coordinates]), [1, rest]];
  const next = frames.findIndex(([at]) => at > progress);
  const [fromAt, from] = frames[next - 1];
  const [toAt, to] = frames[next];
  const f = smooth((progress - fromAt) / (toAt - fromAt));
  return from.map((a, i) => a + (to[i] - a) * f);
}

const channelRest = { rotate: 0, scale: 1, scaleX: 1, scaleY: 1, x: 0, y: 0 };

function track(motion, channel) {
  const points = [[0, channelRest[channel]]];
  for (const key of motion.keys) if (channel in key) points.push([key.at, key[channel]]);
  if (points.at(-1)[0] < 1) points.push([1, channelRest[channel]]);
  const n = points.length;
  const secants = [];
  for (let i = 0; i < n - 1; i++) secants.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
  const slopes = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) slopes[i] = secants[i - 1] * secants[i] <= 0 ? 0 : (secants[i - 1] + secants[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (secants[i] === 0) { slopes[i] = 0; slopes[i + 1] = 0; continue; }
    const a = slopes[i] / secants[i];
    const b = slopes[i + 1] / secants[i];
    const length = a * a + b * b;
    if (length > 9) {
      const tau = 3 / Math.sqrt(length);
      slopes[i] = tau * a * secants[i];
      slopes[i + 1] = tau * b * secants[i];
    }
  }
  return x => {
    if (x <= points[0][0]) return points[0][1];
    if (x >= points[n - 1][0]) return points[n - 1][1];
    let k = 0;
    while (x > points[k + 1][0]) k++;
    const span = points[k + 1][0] - points[k][0];
    const t = (x - points[k][0]) / span;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * points[k][1] + (t3 - 2 * t2 + t) * span * slopes[k]
      + (-2 * t3 + 3 * t2) * points[k + 1][1] + (t3 - t2) * span * slopes[k + 1];
  };
}

// [a, b, c, d, tx, ty]: x' = a x + c y + tx, y' = b x + d y + ty.
function transform(motion, progress) {
  if (!motion) return [1, 0, 0, 1, 0, 0];
  const value = channel => track(motion, channel)(progress);
  const [ox, oy] = motion.origin;
  const radians = value("rotate") * Math.PI / 180;
  const sx = value("scale") * value("scaleX");
  const sy = value("scale") * value("scaleY");
  const a = Math.cos(radians) * sx;
  const b = Math.sin(radians) * sx;
  const c = -Math.sin(radians) * sy;
  const d = Math.cos(radians) * sy;
  return [a, b, c, d, ox + value("x") - (a * ox + c * oy), oy + value("y") - (b * ox + d * oy)];
}

const concat = (first, then) => [
  then[0] * first[0] + then[2] * first[1], then[1] * first[0] + then[3] * first[1],
  then[0] * first[2] + then[2] * first[3], then[1] * first[2] + then[3] * first[3],
  then[0] * first[4] + then[2] * first[5] + then[4], then[1] * first[4] + then[3] * first[5] + then[5],
];

function drawn(clip, part, progress) {
  const m = concat(transform(part.motion, progress), transform(clip.motion, progress));
  const points = pathAt(part, progress);
  const out = [];
  for (let i = 0; i < points.length; i += 2) {
    out.push(m[0] * points[i] + m[2] * points[i + 1] + m[4], m[1] * points[i] + m[3] * points[i + 1] + m[5]);
  }
  return out;
}

const samples = Array.from({ length: 241 }, (_, i) => i / 240);

function checkMotion(motion, label) {
  if (!motion) return;
  assert.equal(motion.origin.length, 2, `${label}: origin is a point`);
  assert.ok(motion.keys.length > 0, `${label}: motion has keys`);
  let last = 0;
  for (const key of motion.keys) {
    assert.ok(key.at > last && key.at <= 1, `${label}: keys run forward within the clip`);
    for (const channel of Object.keys(key)) {
      assert.ok(channel === "at" || Object.hasOwn(channelRest, channel), `${label}: unknown channel ${channel}`);
    }
    last = key.at;
  }
}

for (const [icon, names] of Object.entries(icons)) {
  test(`${icon}: every frame keeps its topology and stays inside the artboard`, () => {
    const clip = readIcon(icon);
    assert.deepEqual(clip.parts.map(p => p.name), names);
    assert.equal(clip.symbol, undefined, "All icons, including the gear, use the same vector renderer");
    // Every tab moves for the same time, so switching between them feels even.
    assert.equal(clip.duration, 0.55);
    checkMotion(clip.motion, icon);
    for (const part of clip.parts) {
      assert.equal(part.stroke, 1.75, "Every path shares one line weight");
      checkMotion(part.motion, part.name);
      const rest = parse(part.rest);
      let last = 0;
      for (const pose of part.poses ?? []) {
        assert.ok(pose.at > last && pose.at < 1, "Poses belong between the two shared rest frames");
        assert.deepEqual(parse(pose.path).verbs, rest.verbs, `${part.name}: poses keep the rest path's verbs`);
        last = pose.at;
      }

      // The context scales by the outline factor and strokes at that scale;
      // Bézier curves stay inside their control points' convex hull.
      const radius = part.stroke * outline / 2;
      let travel = 0;
      for (const progress of samples) {
        const points = drawn(clip, part, progress);
        for (const [i, value] of points.entries()) {
          const coordinate = 12 + (value - 12) * outline;
          assert.ok(coordinate >= radius && coordinate <= 24 - radius,
            `${part.name} leaves the 24 pt artboard at ${progress.toFixed(3)}: ${coordinate}`);
          travel = Math.max(travel, Math.abs(value - rest.coordinates[i]));
        }
      }

      if (still.includes(part.name)) {
        assert.equal(part.poses, undefined, `${part.name} stays in its resting pose`);
        assert.equal(part.motion, undefined, `${part.name} stays in place`);
      } else {
        // A small shape that pops in place moves little but changes size a lot.
        const pop = Math.max(0, ...(part.motion?.keys ?? []).flatMap(key =>
          ["scale", "scaleX", "scaleY"].filter(c => c in key).map(c => Math.abs(key[c] - 1))));
        assert.ok(travel >= 1 || pop >= 0.25,
          `${part.name} must move visibly (${travel.toFixed(2)} pt, ${Math.round(pop * 100)}% scale)`);
      }
    }
  });

  test(`${icon}: the last frame is the resting icon`, () => {
    const clip = readIcon(icon);
    for (const part of clip.parts) {
      const rest = parse(part.rest).coordinates;
      const end = drawn(clip, part, 1);
      if (part.symmetry) {
        // A shape with rotational symmetry may end some turns further on.
        assert.ok(end.every((_, i) => i % 2 === 1 || rest.some((__, j) => j % 2 === 0
          && Math.hypot(end[i] - rest[j], end[i + 1] - rest[j + 1]) < 0.02)),
          `${part.name} ends on its resting outline`);
      } else {
        assert.ok(end.every((value, i) => Math.abs(value - rest[i]) < 1e-9), `${part.name} ends at rest`);
      }
    }
  });
}

test("settings: the gear turns whole teeth and ends where it began", () => {
  const [gear, hub] = readIcon("settings").parts;
  assert.equal(gear.poses, undefined, "The gear turns as a whole instead of morphing");
  assert.equal(gear.symmetry, 45);
  assert.deepEqual(gear.motion.origin, [12, 12]);
  const final = gear.motion.keys.at(-1);
  assert.equal(final.at, 1);
  assert.equal(final.rotate % gear.symmetry, 0, "It stops on a whole tooth");
  assert.equal(final.rotate, 135, "Three teeth: three eighths of a turn");

  // Eight equal teeth: turned by 45°, the outline lands on itself.
  const rest = parse(gear.rest).coordinates.map(n => n - 12);
  const cos = Math.cos(Math.PI / 4);
  const sin = Math.sin(Math.PI / 4);
  for (let i = 0; i < rest.length; i += 2) {
    const x = rest[i] * cos - rest[i + 1] * sin;
    const y = rest[i] * sin + rest[i + 1] * cos;
    const nearest = Math.min(...rest.filter((_, j) => j % 2 === 0).map((_, k) => Math.hypot(x - rest[2 * k], y - rest[2 * k + 1])));
    assert.ok(nearest < 0.02, "Every tooth point lands on another after a 45° turn");
  }

  // Turning keeps every tooth's profile: no point moves toward or away from the hub.
  const clip = readIcon("settings");
  const radii = rest.filter((_, i) => i % 2 === 0).map((_, k) => Math.hypot(rest[2 * k], rest[2 * k + 1]));
  for (const progress of samples) {
    const whole = track(clip.motion, "scale")(progress);
    const points = drawn({ ...clip, motion: undefined }, gear, progress).map(n => n - 12);
    for (let k = 0; k < radii.length; k++) {
      assert.ok(Math.abs(Math.hypot(points[2 * k], points[2 * k + 1]) - radii[k]) < 1e-6);
    }
    assert.ok(whole > 0.9 && whole < 1.05);
  }
  assert.equal(hub.motion, undefined);
});
