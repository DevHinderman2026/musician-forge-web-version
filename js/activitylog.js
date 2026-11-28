// The activity log (area 9): what a problem report is made from, in place of the log file Musician Forge for
// Windows writes. The page keeps the last 500 lines, in memory and in the browser's storage, so the lines of
// earlier sessions survive a crash or a closed tab. Each line has the time and one of: a window opened or closed, a
// control pressed (its name), a command, an announcement, an error with its place in the code, a change in the
// sound, or a storage result.
//
// It never holds notes, recordings, the names of songs, tracks, regions, sections or projects, or file names: every
// line is scrubbed of the names the page knows before it is kept, and nothing typed into a box is ever written
// down. Lines older than 7 days are dropped. Nothing is ever sent anywhere: the log leaves the computer only when
// the person copies or saves a problem report and sends it themselves.

const KEY = 'musician-forge-web.activity-log';
const MAX_LINES = 500;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FILE_TYPES = 'wav|wave|mp3|m4a|mp4|aac|flac|ogg|oga|opus|aif|aiff|w64|au|wma|caf|mid|midi|mfweb|mforge|json|zip|txt|sf2';
const LENGTH_WORDS = '(?:[\\d.]+ quarter notes?|(?:dotted )?(?:whole|half|quarter|eighth|sixteenth|thirty-second|sixty-fourth) note(?: triplet)?)';
// a line of the Event list ("Bar 2, beat 3: G 3, velocity 80, eighth note"), and a note by its name ("F sharp 2")
const NOTE_LINE = new RegExp(`(Bar \\d+, beat [\\d.]+): [^,]{1,40}, velocity \\d{1,3}, ${LENGTH_WORDS}`, 'g');
const NOTE_NAME = /\b[A-G](?: sharp| flat)? -?\d\b/g;
const FILE_NAME = new RegExp(`[^\\s"'(),:;]+\\.(?:${FILE_TYPES})\\b`, 'gi');

const two = (n) => String(n).padStart(2, '0');
export function stamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
function utcOffsetWords() {
  const minutes = -new Date().getTimezoneOffset();
  if (!minutes) return 'UTC';
  const sign = minutes < 0 ? 'minus' : 'plus', a = Math.abs(minutes), h = Math.floor(a / 60), m = a % 60;
  return `UTC ${sign} ${h}${m ? ` hours ${m} minutes` : h === 1 ? ' hour' : ' hours'}`;
}
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Take every name out of a line. names: the names never to keep (longest first is worked out here).
export function scrub(text, names = []) {
  let out = String(text).replace(/\s+/g, ' ').trim();
  const wanted = [...new Set(names.map((n) => String(n || '').trim()).filter((n) => n.length >= 2 && !/^\d+$/.test(n)))].sort((a, b) => b.length - a.length);
  if (wanted.length) {
    // a name counts where it stands on its own, not inside a longer word
    const found = new RegExp(`(^|[^\\p{L}\\p{N}])(?:${wanted.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
    out = out.replace(found, '$1[name]');
  }
  out = out.replace(NOTE_LINE, '$1: [note]').replace(FILE_NAME, '[file]').replace(NOTE_NAME, '[note]');
  return out.length > 300 ? `${out.slice(0, 300)}...` : out;
}

export class ActivityLog {
  // names(): the names the page knows now (the song's, its tracks', regions' and sections', the projects').
  constructor({ names = () => [], store = null } = {}) {
    this.names = names;
    this.store = store || safeStore();
    // each time the page is loaded is a session of its own, so two tabs (the workstation, and the Contact page
    // opened beside it) never write over each other's lines
    this.session = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.extra = new Set(); // file names chosen in this session, and other names to keep out
    this.earlier = []; // [time in ms, text] of the other sessions
    this.lines = []; // this session's
    this.dirty = false; this.timer = null;
    this._read();
    this.add(`session started (times are local, ${utcOffsetWords()})`);
  }

  // The lines kept in the browser's storage: [time in ms, text, session], without the ones older than 7 days.
  _stored() {
    try {
      const kept = JSON.parse(this.store.getItem(KEY) || 'null');
      const old = Date.now() - MAX_AGE_MS;
      if (!kept || !Array.isArray(kept.lines)) return [];
      return kept.lines.filter((l) => Array.isArray(l) && typeof l[0] === 'number' && typeof l[1] === 'string' && l[0] >= old);
    } catch (e) { return []; }
  }
  // The other sessions' lines as the storage has them now (another tab may have added some since).
  _read() { this.earlier = this._stored().filter((l) => l[2] !== this.session).slice(-MAX_LINES); }

  // A name to keep out of every later line (a file chosen from the computer, with and without its ending).
  keepOut(name) {
    const text = String(name || '').trim();
    if (!text) return;
    this.extra.add(text);
    const stem = text.replace(/\.[^.]+$/, '');
    if (stem && stem !== text) this.extra.add(stem);
  }

  // One line. The same line again straight away is counted on the line before ("command: nudgeLater (x12)").
  add(text) {
    let line;
    try { line = scrub(text, [...this.names(), ...this.extra]); } catch (e) { line = 'a line that could not be written down'; }
    if (!line) return;
    const last = this.lines[this.lines.length - 1];
    if (last && last[2] === line) { last[3] = (last[3] || 1) + 1; last[0] = Date.now(); last[1] = `${line} (x${last[3]})`; }
    else this.lines.push([Date.now(), line, line, 1]);
    const room = Math.max(50, MAX_LINES - Math.min(this.earlier.length, MAX_LINES - 50));
    if (this.lines.length > room) this.lines.splice(0, this.lines.length - room);
    this.dirty = true;
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 2000);
  }

  // Write the lines to the browser's storage now (also when the page is hidden or closed): what the storage holds
  // of the other sessions stays, and this session's lines are put in their place among them.
  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      this._read();
      const mine = this.lines.map((l) => [l[0], l[1], this.session]);
      const all = [...this.earlier, ...mine].sort((a, b) => a[0] - b[0]).slice(-MAX_LINES);
      this.store.setItem(KEY, JSON.stringify({ lines: all }));
    } catch (e) { /* storage full or switched off: the report still has this session's lines */ }
  }

  // The report as plain text, one line each: the About details, then earlier sessions, then this one.
  report(aboutLines = []) {
    this._read(); // (with what another tab has written since)
    const out = ['Musician Forge Web Edition: problem report', `Made ${stamp(Date.now())} (times are local, ${utcOffsetWords()})`, '', 'About', ...aboutLines, ''];
    out.push('Earlier sessions');
    if (this.earlier.length) for (const [at, text] of this.earlier) out.push(`${stamp(at)}  ${text}`); else out.push('(none kept)');
    out.push('', 'This session');
    for (const l of this.lines) out.push(`${stamp(l[0])}  ${l[1]}`);
    out.push('', 'This report holds no notes, no recordings, and no names of songs, tracks, projects or files.');
    return out.join('\n');
  }
}

// The browser's own small storage, or one in memory where the browser gives none (a private window, a setting).
function safeStore() {
  try { const s = window.localStorage; const k = `${KEY}.test`; s.setItem(k, '1'); s.removeItem(k); return s; } catch (e) {
    const kept = new Map();
    return { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } };
  }
}

// An error as one line: what it says, and its place in the code (the first places of its stack, without the
// site's address).
export function errorLine(error) {
  const words = String((error && error.message) || error || 'unknown error').replace(/\s+/g, ' ').slice(0, 200);
  const kind = error && error.name && !words.startsWith(error.name) ? `${error.name}: ` : '';
  const places = [];
  for (const line of String((error && error.stack) || '').split('\n')) {
    const m = /([\w.-]+\.m?js):(\d+):(\d+)/.exec(line);
    if (m) places.push(`${m[1]}:${m[2]}`);
    if (places.length >= 3) break;
  }
  return `${kind}${words}${places.length ? ` at ${places.join(', ')}` : ''}`;
}
