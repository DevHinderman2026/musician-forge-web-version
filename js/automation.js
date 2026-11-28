// Automation: a track's volume, pan and effect settings changing over time.
// The page's side of the Windows version's automation.py.
//
// A track can have one lane for each thing that changes: its volume, its pan,
// or one setting of one of its effects (for example the reverb's mix). A lane
// is a list of points; each point has a place in the song (in ticks), a
// value, and whether the value glides to the next point (a straight line) or
// holds until it (a step). Once a lane has points it sets that value for the
// whole song: before its first point the first point's value, after its last
// point the last point's value. A lane can be turned off, and then the
// track's own setting is used again.
//
// Lanes are stored on the track as plain lists, as on Windows:
//   { target: 'volume' | 'pan' | 'effect', effect: effect id or null, param: setting key or null,
//     on: true, points: [[tick, value, glide], ...] }
// Effects are named by their id, so a lane keeps its effect when effects are moved up or down.

import * as S from './song.js';
import * as Fx from './effects.js';

export const VOLUME = 'volume', PAN = 'pan', EFFECT = 'effect';
export const MAX_POINTS = 5000; // per lane

// ---- What a lane changes -------------------------------------------------------
export const targetKey = (lane) => [lane.target, lane.effect ?? null, lane.param ?? null];
export const sameTarget = (a, b) => a[0] === b[0] && (a[1] ?? null) === (b[1] ?? null) && (a[2] ?? null) === (b[2] ?? null);
export function newLane(target, effectId = null, param = null) {
  return { target, effect: target === EFFECT ? effectId : null, param: target === EFFECT ? param : null, on: true, points: [] };
}
export function effectById(track, effectId) {
  const index = track.effects.findIndex((e) => e.id === effectId);
  return index >= 0 ? [index, track.effects[index]] : [null, null];
}
// The setting an effect lane changes, or null (a volume or pan lane, or a lost effect).
export function paramOf(track, lane) {
  if (lane.target !== EFFECT) return null;
  const [, effect] = effectById(track, lane.effect);
  if (!effect) return null;
  return Fx.TYPE_BY_KEY[effect.type].params.find((p) => p.key === lane.param) || null;
}
// [lowest, highest, decimals, unit word] of a lane's values.
export function valueRange(track, lane) {
  if (lane.target === VOLUME) return [0, 100, 0, 'percent'];
  if (lane.target === PAN) return [-100, 100, 0, ''];
  const p = paramOf(track, lane);
  if (!p) return [0, 100, 0, ''];
  if (p.kind === 'percent') return [0, 100, 0, 'percent'];
  return [p.low, p.high, p.decimals, p.unit];
}
export function clampValue(track, lane, value) {
  const [low, high, decimals] = valueRange(track, lane);
  const number = typeof value === 'string' ? Number(value.trim().replace(',', '.')) : Number(value);
  if (value === null || value === '' || Number.isNaN(number)) throw new Error('The value must be a number');
  return Fx.pyRound(Math.min(high, Math.max(low, number)), decimals);
}
// "Volume", "Pan", or "Reverb 2: Mix (how much reverb)".
export function laneName(track, lane) {
  if (lane.target === VOLUME) return 'Volume';
  if (lane.target === PAN) return 'Pan';
  const [index, effect] = effectById(track, lane.effect), p = paramOf(track, lane);
  if (!effect || !p) return 'An effect that was removed';
  return `${Fx.TYPE_BY_KEY[effect.type].name} ${index + 1}: ${p.label}`;
}
export function spokenValue(track, lane, value) {
  if (lane.target === VOLUME) return `volume ${Fx.formatValue(value)}`;
  if (lane.target === PAN) {
    const v = Fx.pyRound(value);
    return v === 0 ? 'pan center' : `pan ${Math.abs(v)} percent ${v < 0 ? 'left' : 'right'}`;
  }
  const p = paramOf(track, lane);
  return p ? p.spoken(value) : Fx.formatValue(value);
}
// Everything on a track that can have a lane: [[target key, name]].
export function automatableTargets(track) {
  const found = [[[VOLUME, null, null], 'Volume'], [[PAN, null, null], 'Pan']];
  track.effects.forEach((effect, index) => {
    if (!Fx.RUNNING.has(effect.type)) return; // pitch correction is worked out for whole recordings, so it cannot change over time
    const kind = Fx.TYPE_BY_KEY[effect.type];
    for (const p of kind.params) if (p.automatable) found.push([[EFFECT, effect.id, p.key], `${kind.name} ${index + 1}: ${p.label}`]);
  });
  return found;
}

// ---- Reading a lane ------------------------------------------------------------
// A lane's value at `tick` (points sorted by tick; null if there are none).
export function valueAt(points, tick) {
  if (!points.length) return null;
  let i = -1;
  for (let k = 0; k < points.length && points[k][0] <= tick; k++) i = k;
  if (i < 0) return points[0][1];
  const [t0, v0] = points[i], glide = points[i].length > 2 ? points[i][2] : true;
  if (i + 1 >= points.length || !glide) return v0;
  const [t1, v1] = points[i + 1];
  if (t1 <= t0) return v1;
  return v0 + (v1 - v0) * (tick - t0) / (t1 - t0);
}
// Positions in words (song.js keeps them, as the chord track says them too).
export const describePosition = (song, tick) => S.describePosition(song, tick);
export const spokenBarPosition = (song, tick) => S.spokenBarPosition(song, tick);
export const barAndBeat = (song, tick) => S.barAndBeat(song, tick);
// "Bar 5, beat 1: volume 80, glides to volume 60 by bar 7, beat 1."
export function describePoint(song, track, lane, index) {
  const points = lane.points, [tick, value, glide] = points[index];
  const text = `${describePosition(song, tick)}: ${spokenValue(track, lane, value)}`;
  if (index + 1 >= points.length) return `${text}, stays there to the end`;
  const following = points[index + 1];
  if (glide && following[1] !== value) return `${text}, glides to ${spokenValue(track, lane, following[1])} by ${describePosition(song, following[0]).toLowerCase()}`;
  return `${text}, holds until the next point`;
}
// "Volume: 4 points, on" (the lane list).
export function describeLane(track, lane) {
  const count = lane.points.length;
  let text = `${laneName(track, lane)}: ${count} point${count === 1 ? '' : 's'}`;
  if (!count) text += ' (no effect until it has a point)';
  return text + (lane.on !== false ? ', on' : ", off (the track's own setting is used)");
}

// In time order, one point per tick (a later entry for the same tick wins).
export function sortPoints(points) {
  const byTick = new Map();
  for (const p of points) byTick.set(Math.trunc(p[0]), [Math.trunc(p[0]), p[1], !!p[2]]);
  return [...byTick.keys()].sort((a, b) => a - b).map((t) => byTick.get(t));
}

// Valid lanes from a project file: unknown targets, lost effects and bad points are dropped.
export function cleanLanes(raw, track) {
  const lanes = [], seen = [];
  for (const item of raw || []) {
    if (!item || typeof item !== 'object' || ![VOLUME, PAN, EFFECT].includes(item.target)) continue;
    const lane = newLane(item.target, item.effect, item.param);
    lane.on = item.on === undefined ? true : !!item.on;
    if (lane.target === EFFECT && !paramOf(track, lane)) continue;
    const key = targetKey(lane);
    if (seen.some((k) => sameTarget(k, key))) continue;
    const points = [];
    for (const p of (Array.isArray(item.points) ? item.points : []).slice(0, MAX_POINTS)) {
      if (!Array.isArray(p) || !Number.isFinite(Number(p[0])) || p[0] === null) continue;
      let value;
      try { value = clampValue(track, lane, p[1]); } catch { continue; }
      const tick = Math.trunc(Number(p[0]));
      if (tick >= 0) points.push([tick, value, p.length > 2 ? !!p[2] : true]);
    }
    lane.points = sortPoints(points);
    seen.push(key); lanes.push(lane);
  }
  return lanes;
}

export function hasAutomation(song) { return song.tracks.some((t) => (t.automation || []).some((lane) => lane.points.length)); }

// The lanes as the engine reads them (engine/effects.js, AutomationPlayer): those that are on and have
// points. An effect lane names the effect's place among the track's running effects; a lane whose
// effect is off (or gone) is left out, so the effect's own settings apply.
export function lanesForEngine(song, effectsOverride = null) {
  const out = [];
  for (const track of song.tracks) {
    const lanes = (track.automation || []).filter((lane) => lane.on !== false && lane.points.length);
    if (!lanes.length) continue;
    const chainEffects = (effectsOverride && effectsOverride.get(track.id)) || track.effects || [];
    const running = chainEffects.filter((e) => e.on !== false && Fx.RUNNING.has(e.type));
    for (const lane of lanes) {
      if (lane.target === VOLUME || lane.target === PAN) { out.push({ trackId: track.id, target: lane.target, points: structuredClone(lane.points) }); continue; }
      const p = paramOf(track, lane), index = running.findIndex((e) => e.id === lane.effect);
      if (!p || index < 0) continue;
      out.push({ trackId: track.id, target: EFFECT, points: structuredClone(lane.points), index, key: p.key, decimals: p.kind === 'percent' ? 0 : p.decimals });
    }
  }
  return out.length ? out : null;
}
