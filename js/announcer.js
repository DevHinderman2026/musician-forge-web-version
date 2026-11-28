// The announcer (area 5): one place that hands words to the screen reader.
// First choice is document.ariaNotify; the fallback is a pair of live
// regions (polite and assertive) that exist from page load, with a pair at
// the end of every open modal dialog.
//
// Kinds, as on Windows (speech.py):
//   reply   - at once, priority high (M in the Tracks list, comma, period)
//   pressed - 200 ms after a button or check box ran its command
//   list    - 200 ms after a list window's command
//   window  - 600 ms after a window opened or closed
//   news    - at once, priority normal, never replaced by waiting words
//   kept    - 200 ms later, never replaced (a guitar pack's result)

const DELAYS = { reply: 0, pressed: 200, list: 200, window: 600, news: 0, kept: 200 };

export class Announcer {
  constructor() {
    this.mode = 'auto'; // 'auto' | 'live'
    this.waiting = null; // the one replaceable message waiting to go out
    this.timer = null;
    this.batch = null; // words collected during one command
    this.last = '';
    this.onSend = null; // called with every message as it goes out (the activity log)
    this.polite = document.getElementById('live-polite');
    this.assertive = document.getElementById('live-assertive');
  }

  // Automatically: ariaNotify where the browser has it, except on Chromebooks.
  usesNotify() {
    if (this.mode === 'live') return false;
    if (typeof document.ariaNotify !== 'function') return false;
    if (/CrOS/.test(navigator.userAgent)) return false;
    return true;
  }

  howText() {
    return this.usesNotify()
      ? 'Announcements: through your screen reader, as notifications.'
      : 'Announcements: through your screen reader, by live regions.';
  }

  // Collect words during one command so one message goes out, joined.
  beginCommand() { if (!this.batch) this.batch = { parts: [], kind: null }; }
  endCommand() {
    const b = this.batch; this.batch = null;
    if (b && b.parts.length) this._schedule(b.parts.join('. '), b.kind || 'pressed');
  }

  // logged: false for words that must not go into the activity log (the name of each note played, area 9).
  say(text, kind = 'pressed', logged = true) {
    if (!text) return;
    this.last = text; // the last words said, so a refusal repeated at every key is said once
    if (this.batch && kind !== 'reply' && kind !== 'news') {
      this.batch.parts.push(text.replace(/\.$/, ''));
      if (!this.batch.kind || DELAYS[kind] > DELAYS[this.batch.kind]) this.batch.kind = kind;
      return;
    }
    this._schedule(text, kind, logged);
  }

  _schedule(text, kind, logged = true) {
    const priority = kind === 'reply' ? 'high' : 'normal';
    const delay = DELAYS[kind] ?? 200;
    if (kind === 'news') { this._send(text, priority, logged); return; }
    if (kind === 'kept') { setTimeout(() => this._send(text, priority, logged), delay); return; }
    // Replaceable: newer waiting words replace older ones.
    if (this.timer) clearTimeout(this.timer);
    this.waiting = { text, priority, logged };
    if (delay === 0) { this.timer = null; this._flush(); return; }
    this.timer = setTimeout(() => { this.timer = null; this._flush(); }, delay);
  }

  // Drop whatever is waiting (F6 pressed again quickly).
  dropWaiting() { if (this.timer) clearTimeout(this.timer); this.timer = null; this.waiting = null; }

  _flush() {
    const w = this.waiting; this.waiting = null;
    if (w) this._send(w.text, w.priority, w.logged);
  }

  _target() {
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    return dialogs.length ? dialogs[dialogs.length - 1] : (document.querySelector('main') || document.body);
  }

  _send(text, priority, logged = true) {
    // (the activity log keeps what was said, as it went out)
    if (logged && this.onSend) { try { this.onSend(text); } catch (e) { /* the log must never stop the words */ } }
    if (this.usesNotify()) {
      try { this._target().ariaNotify(text, { priority }); return; } catch (e) { /* fall through to live regions */ }
    }
    const dialog = this._target();
    let region;
    if (dialog.tagName === 'DIALOG') region = dialog.querySelector(priority === 'high' ? '.live-assertive' : '.live-polite');
    region = region || (priority === 'high' ? this.assertive : this.polite);
    if (!region) return;
    // To say the same words twice in a row, empty the region first.
    region.textContent = '';
    setTimeout(() => { region.textContent = text; }, 100);
  }
}
