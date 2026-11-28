// The performance check (area 9): a page outside the workstation that plays the stress song (js/stresssong.js)
// through the real sound engine for 4 minutes and says, in words, whether this computer kept up. It measures what
// the workstation's own struggle warning measures (js/app.js): the dropouts the browser counts, where it counts
// them, and the share of each second the audio thread spent making sound. The result can be copied, and it goes
// into the activity log, so a problem report carries it. Nothing is sent anywhere.

import { Engine } from './engine/engine.js';
import { Transport } from './engine/transport.js';
import { Announcer } from './announcer.js';
import { ActivityLog } from './activitylog.js';
import { stressSong, STRESS } from './stresssong.js';
import { VERSION } from './help.js';

const $ = (id) => document.getElementById(id);
const announcer = new Announcer();
const log = new ActivityLog();
const say = (text, kind = 'news') => announcer.say(text, kind);
const start = $('stress-start'), stop = $('stress-stop'), now = $('stress-now');
$('stress-version').textContent = `Musician Forge Web Edition, version ${VERSION}.`;

export const WORDS = {
  loading: 'Loading instruments',
  started: (seconds) => `The check has started: ${STRESS.tracks} tracks for ${WORDS.time(seconds)}.`,
  noSounds: 'The instrument sounds are not in this browser yet. Open the workstation once, so they are loaded, then come back to this page.',
  noBrowser: 'This browser cannot run the workstation, so the check cannot run here.',
  elsewhere: 'The workstation is open in another tab. Close that tab, then start the check again.',
  failed: 'The check could not start. Reload the page and try again.',
  time: (seconds) => { const m = Math.floor(seconds / 60), s = seconds % 60; return [m ? `${m} minute${m === 1 ? '' : 's'}` : '', s || !m ? `${s} second${s === 1 ? '' : 's'}` : ''].filter(Boolean).join(' '); },
  dropouts: (count) => (count === null ? '' : count === 0 ? 'No dropouts.' : `${count} dropout${count === 1 ? '' : 's'}.`),
  progress: (seconds, total, busy, dropouts) => `${WORDS.time(seconds)} of ${WORDS.time(total)}. The sound engine is busy ${busy} percent of the time. ${WORDS.dropouts(dropouts)}`.trim(),
  passed: (tracks) => `Passed. This computer played ${tracks} tracks with 6 effects each and kept up.`,
  nearly: (tracks) => `Nearly. This computer played ${tracks} tracks with 6 effects each, but the sound dropped out now and then. A song this large may crackle here; smaller songs should be fine.`,
  notPassed: (tracks) => `Not passed. This computer could not keep up with ${tracks} tracks with 6 effects each. Songs with fewer tracks or fewer effects will play better, and an export is never hurt by a slow computer.`,
  stoppedEarly: (seconds) => `The check was stopped after ${WORDS.time(seconds)}, so this result covers only that part.`,
  hidden: 'The tab was not in front the whole time, so the browser may have slowed the page down and the figures may be worse than they should be. Run the check again with the tab in front.',
  copied: 'Copied the result. Paste it into your email.',
  notCopied: 'The browser did not allow copying. Select the result on the page and copy it yourself.',
};

const WARM_SECONDS = 2;
let running = null; // while the check runs: { engine, transport, timer, ... }

// The same test the main page makes before it opens the workstation.
function supported() {
  const ua = navigator.userAgent;
  const mobile = /iPhone|Android/.test(ua) || (navigator.userAgentData && navigator.userAgentData.mobile) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const safari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox|CriOS|FxiOS/.test(ua) && navigator.vendor === 'Apple Computer, Inc.';
  return !mobile && !safari && !!window.AudioWorkletNode && !!(navigator.storage && navigator.storage.getDirectory);
}
// One sound engine at a time: the workstation holds this lock while it is open in a tab.
let locked = false; // (this page holds it from its first check on)
function takeLock() {
  return new Promise((resolve) => {
    if (locked || !navigator.locks) return resolve(true);
    navigator.locks.request('musician-forge-workstation', { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      locked = true;
      resolve(true);
      return new Promise(() => {}); // held until the tab closes
    });
    return undefined;
  });
}
const tell = (text) => { now.textContent = text; say(text); };

async function begin() {
  if (running) return;
  $('stress-result').hidden = true;
  if (!supported()) return tell(WORDS.noBrowser);
  if (!await takeLock()) return tell(WORDS.elsewhere);
  const engine = new Engine();
  let last = 0;
  try {
    if ((await engine.whatIsMissing()).soundfont) return tell(WORDS.noSounds);
    start.hidden = true;
    tell(WORDS.loading);
    await engine.start((percent) => { const ten = Math.floor(percent / 10) * 10; if (ten > last && ten < 100) { last = ten; say(`${WORDS.loading}, ${ten} percent`); } }, {});
    if (engine.kind !== 'engine') { start.hidden = false; return tell(WORDS.noSounds); }
  } catch (e) { console.error(e); start.hidden = false; return tell(WORDS.failed); }
  const settings = { metronome: false, all_sections: true, master_volume: 100 };
  const transport = new Transport(engine, settings);
  // (4 minutes; the automatic checks ask for a shorter song with ?bars=8)
  const asked = Number(new URLSearchParams(location.search).get('bars'));
  const bars = Number.isInteger(asked) && asked >= 2 && asked <= STRESS.bars ? asked : STRESS.bars;
  const { song, players } = stressSong({ bars, app: { engine } });
  transport.performanceFor = (track, region, leadInto) => players.performanceFor(track, region, leadInto);
  transport.setSong(song);
  // (the sound engine takes the song in before Play is pressed, as in the workstation, where a song is there long
  // before it is played)
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const z = { engine, transport, song, total: bars * 2, delay: engine.delayMs(), seconds: 0, busy: [], counted: engine.dropouts(), dropouts: engine.dropouts() === null ? null : 0, struggled: 0, recent: [], wasHidden: document.hidden, busyMs: engine.health.busyMs, made: engine.health.seconds, ended: false };
  running = z;
  transport.on('end', () => finish(false));
  stop.hidden = false; stop.focus();
  tell(WORDS.started(z.total));
  log.add(`performance check: started (${song.tracks.length} tracks, ${song.tracks.reduce((n, t) => n + t.effects.length, 0)} effects)`);
  transport.play();
  z.timer = setInterval(() => second(z), 1000);
}

// Once a second, as the workstation's struggle warning counts (js/app.js, _struggleSecond).
function second(z) {
  const e = z.engine;
  const busyMs = e.health.busyMs - z.busyMs, made = e.health.seconds - z.made;
  z.busyMs = e.health.busyMs; z.made = e.health.seconds;
  if (document.hidden) z.wasHidden = true;
  if (z.transport.state === 'stopped') return;
  z.seconds++;
  const share = made > 0.25 ? busyMs / 1000 / made : 0;
  z.busy.push(share);
  const counted = e.dropouts(), before = z.counted;
  z.counted = counted;
  let dropped;
  // (the first two seconds are not counted: the browser is still making the engine's code fast, so the start of
  // the very first song after a page loads can crackle on any computer)
  if (z.seconds <= WARM_SECONDS) dropped = false;
  else if (counted !== null && before !== null && !document.hidden) { dropped = counted > before; if (dropped) z.dropouts += counted - before; }
  else { dropped = share > 0.8; }
  if (z.seconds <= WARM_SECONDS) z.busy.pop(); // (nor is how busy it was then)
  z.recent.push(dropped); if (z.recent.length > 5) z.recent.shift();
  if (z.recent.filter(Boolean).length >= 3) { z.struggled++; z.recent = []; } // (where the workstation would have said it is struggling)
  if (z.seconds % 30 === 0 && z.seconds < z.total) {
    const lately = z.busy.slice(-30);
    tell(WORDS.progress(z.seconds, z.total, Math.round(100 * lately.reduce((a, b) => a + b, 0) / lately.length), z.dropouts));
  }
}

async function finish(early) {
  const z = running;
  if (!z || z.ended) return;
  z.ended = true;
  clearInterval(z.timer);
  try { if (early) await z.transport.stop(); } catch (e) { /* stopped already */ }
  z.transport.stopAll();
  try { await z.engine.ctx.close(); } catch (e) { /* closed already */ }
  running = null;
  const tracks = z.song.tracks.length, busy = z.busy.length ? z.busy : [0];
  const mean = Math.round(100 * busy.reduce((a, b) => a + b, 0) / busy.length), most = Math.round(100 * Math.max(...busy));
  const over = busy.filter((share) => share > 0.8).length;
  const verdict = z.struggled ? WORDS.notPassed(tracks) : (z.dropouts || over) ? WORDS.nearly(tracks) : WORDS.passed(tracks);
  const lines = [
    `Played for ${WORDS.time(z.seconds)}.`,
    `The sound engine was busy ${mean} percent of the time on average, and ${most} percent in its busiest second.`,
    z.dropouts === null ? `This browser does not count dropouts, so the check went by how busy the sound engine was: it was over 80 percent busy in ${over} second${over === 1 ? '' : 's'}.` : `The browser counted ${z.dropouts} dropout${z.dropouts === 1 ? '' : 's'} (the first 2 seconds are not counted).`,
    z.struggled ? `The workstation would have said "The computer is struggling to play this many tracks" ${z.struggled} time${z.struggled === 1 ? '' : 's'}.` : 'The workstation would never have said that the computer is struggling.',
  ];
  if (early) lines.push(WORDS.stoppedEarly(z.seconds));
  if (z.wasHidden) lines.push(WORDS.hidden);
  lines.push(`Sound delay ${z.delay ?? 0} milliseconds. ${navigator.hardwareConcurrency || 'An unknown number of'} processor threads${navigator.deviceMemory ? `, about ${navigator.deviceMemory} gigabytes of memory` : ''}.`);
  lines.push(`Musician Forge Web Edition, version ${VERSION}. ${navigator.userAgent}`);
  $('stress-verdict').textContent = verdict;
  const list = $('stress-lines'); list.replaceChildren();
  for (const line of lines) { const item = document.createElement('li'); item.textContent = line; list.appendChild(item); }
  $('stress-result').hidden = false;
  stop.hidden = true; start.hidden = false; now.textContent = '';
  $('stress-result-heading').focus();
  say(`${verdict} ${lines[1]} ${lines[2]}`, 'kept');
  log.add(`performance check: ${z.struggled ? 'not passed' : (z.dropouts || over) ? 'nearly' : 'passed'}; ${z.seconds} seconds, busy ${mean} percent on average and ${most} at most, ${z.dropouts === null ? 'dropouts not counted' : `${z.dropouts} dropouts`}, struggling ${z.struggled} times${early ? ', stopped early' : ''}${z.wasHidden ? ', tab hidden for a while' : ''}`);
  window.__stressResult = { verdict, lines, struggled: z.struggled, dropouts: z.dropouts, mean, most, seconds: z.seconds };
}

start.addEventListener('click', () => begin());
stop.addEventListener('click', () => finish(true));
$('stress-copy').addEventListener('click', async () => {
  const text = ['Musician Forge Web Edition: performance check', $('stress-verdict').textContent, ...[...$('stress-lines').children].map((item) => item.textContent)].join('\n');
  try { await navigator.clipboard.writeText(text); say(WORDS.copied, 'pressed'); } catch (e) { say(WORDS.notCopied, 'pressed'); }
});
