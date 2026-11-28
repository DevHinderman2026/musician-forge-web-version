// Reusable controls built the way area 2 describes: a list box whose items
// take focus one at a time, menu buttons, and modal dialogs.

// ---- List box --------------------------------------------------------------
// One Tab stop. Up and Down move, Home and End, Page Up and Page Down by 10.
// The browser's own list control is not used because it types ahead on
// letters, which would steal M for mute and S for solo.
export class ListBox {
  constructor(el, { onKey, onActivate, typeAhead = false, emptyText = '', ownKeys = [] } = {}) {
    this.el = el;
    this.ownKeys = ownKeys; // keys the list gives to onKey instead of moving by them (Page Up and Page Down in the Steps list)
    el.setAttribute('role', 'listbox');
    el.tabIndex = 0;
    this.items = [];
    this.index = 0;
    this.onKey = onKey;
    this.onActivate = onActivate;
    this.typeAhead = typeAhead;
    this.emptyText = emptyText;
    this.digits = ''; this.digitTime = 0;
    el.addEventListener('keydown', (e) => this._keydown(e));
    el.addEventListener('focus', (e) => { if (e.target === el) this._focusItem(this.index, false); });
    el.addEventListener('click', (e) => { const li = e.target.closest('[role=option]'); if (li) this.select(Number(li.dataset.index), true); });
    el.addEventListener('dblclick', (e) => { const li = e.target.closest('[role=option]'); if (li && this.onActivate && this.items.length) this.onActivate(this.index); });
  }

  // texts: the item strings. Keeps the index when it still fits.
  setItems(texts, index = this.index) {
    const hadFocus = this.el.contains(document.activeElement);
    this.items = texts;
    const empty = texts.length === 0;
    this.el.replaceChildren();
    const list = empty ? [this.emptyText] : texts;
    list.forEach((t, i) => {
      const li = document.createElement('div');
      li.setAttribute('role', 'option');
      li.dataset.index = String(i);
      li.textContent = t;
      li.tabIndex = -1;
      li.setAttribute('aria-setsize', String(list.length));
      li.setAttribute('aria-posinset', String(i + 1));
      li.setAttribute('aria-selected', 'false');
      this.el.appendChild(li);
    });
    this.index = empty ? 0 : Math.max(0, Math.min(index, texts.length - 1));
    this._mark();
    // A rebuild must not throw focus out of the list (each item keeps its place).
    if (hadFocus) this._focusItem(this.index, false);
  }

  get empty() { return this.items.length === 0; }

  // Put new words in the list and move it to `index`, so that a screen reader reads the item the list is on once,
  // with its new words (Windows' show_items): the other items change in place, and the item the list is on, when
  // its words changed, is made again and takes the focus again, which is what makes a screen reader read it.
  showItems(texts, index = this.index) {
    if (this.empty || texts.length !== this.items.length) { this.setItems(texts, index); return; }
    const hadFocus = this.el.contains(document.activeElement);
    index = Math.max(0, Math.min(index, texts.length - 1));
    const reread = hadFocus && (index !== this.index || this.items[index] !== texts[index]);
    texts.forEach((text, i) => {
      if (this.items[i] === text) return;
      const old = this.el.children[i];
      if (i === index && hadFocus) { const fresh = old.cloneNode(false); fresh.textContent = text; old.replaceWith(fresh); } else old.textContent = text;
    });
    this.items = texts;
    this.index = index;
    this._mark();
    if (reread) this._focusItem(index, true);
  }

  // Change one item's text in place (M, brackets).
  setItemText(i, text) {
    const li = this.el.children[i];
    if (li) li.textContent = text;
    if (!this.empty) this.items[i] = text;
  }

  _mark() {
    [...this.el.children].forEach((li, i) => {
      const on = i === this.index;
      li.setAttribute('aria-selected', on ? 'true' : 'false');
      li.classList.toggle('current', on);
    });
    const li = this.el.children[this.index];
    if (li) this.el.setAttribute('aria-activedescendant', li.id || (li.id = `${this.el.id}-item-${this.index}`));
  }

  _focusItem(i, scroll = true) {
    this.index = i;
    this._mark();
    const li = this.el.children[i];
    if (li) { li.focus({ preventScroll: !scroll }); if (scroll) li.scrollIntoView({ block: 'nearest' }); }
  }

  select(i, focus = true) {
    if (this.el.children.length === 0) return;
    i = Math.max(0, Math.min(i, this.el.children.length - 1));
    const changed = i !== this.index;
    // (beforeMove(to, from): the words of the two items may change before the list moves, so the screen reader
    // reads the item it lands on once, with its new words: ", selected" in the Tracks and Regions lists)
    if (changed && this.beforeMove && !this.empty) this.beforeMove(i, this.index);
    if (focus) this._focusItem(i); else { this.index = i; this._mark(); }
    if (changed && this.onChange) this.onChange(i);
  }

  focus() { this._focusItem(this.index); }

  _keydown(e) {
    const n = this.el.children.length;
    let handled = !(e.ctrlKey || e.metaKey || e.altKey); // Control, Alt and Command with a key are commands, not movement
    if (handled && this.ownKeys.includes(e.key) && this.onKey) { if (this.onKey(e, this.index) === true) { e.preventDefault(); e.stopPropagation(); } return; }
    if (handled) switch (e.key) {
      case 'ArrowUp': this.select(this.index - 1); break;
      case 'ArrowDown': this.select(this.index + 1); break;
      case 'Home': this.select(0); break;
      case 'End': this.select(n - 1); break;
      case 'PageUp': this.select(this.index - 10); break;
      case 'PageDown': this.select(this.index + 10); break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.shiftKey && this.onActivate && !e.repeat) {
      if (this.onActivate(this.index) !== false) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (this.typeAhead && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const letter = e.key.toLowerCase();
      const start = (this.index + 1) % Math.max(1, n);
      for (let k = 0; k < n; k++) { const i = (start + k) % n; if (this.items[i]?.toLowerCase().startsWith(letter)) { this.select(i); break; } }
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (this.onKey && this.onKey(e, this.index) === true) { e.preventDefault(); e.stopPropagation(); }
  }

  // Typing a track's number (main_window.py, type_ahead_target): digits
  // within 1 second build one number; the same digit again goes to the next
  // item whose number starts with it. Returns the new index or -1.
  numberTarget(digit) {
    const now = Date.now();
    const n = this.items.length;
    if (now - this.digitTime > 1000) this.digits = '';
    this.digitTime = now;
    let want = this.digits + digit;
    if (this.digits && this.digits === digit && Number(this.digits) <= n) {
      // The same digit again: next item starting with it.
      for (let k = 1; k <= n; k++) { const i = (this.index + k) % n; if (String(i + 1).startsWith(digit)) { this.digits = String(i + 1); return i; } }
    }
    if (Number(want) >= 1 && Number(want) <= n) { this.digits = want; return Number(want) - 1; }
    this.digits = digit;
    if (Number(digit) >= 1 && Number(digit) <= n) return Number(digit) - 1;
    return -1;
  }
}

// ---- Menu button --------------------------------------------------------
// The ARIA menu button pattern: Enter, Space or Down Arrow opens the menu on
// its first item; Up and Down move; Right Arrow, Enter or Space opens a
// submenu such as Layout, on its checked item, and Left Arrow closes it;
// Escape closes the menu and returns focus to the button. Each item's name
// ends with its key, as on Windows, with no aria-keyshortcuts.
//
// An item is { label, run, disabled }, or { label, items: [...] } for a
// submenu, or { label, checked: true or false, run } for one of a submenu's
// choices, of which one is checked: Enter chooses it and closes the menu,
// Space chooses it and leaves the menu open.
export class MenuButton {
  constructor(button, itemsFn) {
    this.button = button;
    this.itemsFn = itemsFn;
    this.menu = document.createElement('div');
    this.menu.setAttribute('role', 'menu');
    this.menu.className = 'menu';
    this.menu.hidden = true;
    this.menu.setAttribute('aria-labelledby', button.id);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    button.insertAdjacentElement('afterend', this.menu);
    button.addEventListener('click', () => this.open());
    button.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); this.open(); } });
    this.menu.addEventListener('keydown', (e) => this._keydown(e));
    this.menu.addEventListener('focusout', (e) => { if (!this.menu.contains(e.relatedTarget)) this.close(false); });
    this.levels = []; // the open menus, the submenu last: { el, items, els, current, parent }
  }

  _build(el, items) {
    el.replaceChildren();
    const els = items.map((it) => {
      const item = document.createElement('div');
      const choice = typeof it.checked === 'boolean';
      item.setAttribute('role', choice ? 'menuitemradio' : 'menuitem');
      if (choice) item.setAttribute('aria-checked', it.checked ? 'true' : 'false');
      item.tabIndex = -1;
      item.textContent = it.label;
      if (it.cmd) item.dataset.cmd = it.cmd; // (which command it runs: the check that every key has a control reads it)
      if (it.disabled) item.setAttribute('aria-disabled', 'true');
      if (it.items) { item.setAttribute('aria-haspopup', 'menu'); item.setAttribute('aria-expanded', 'false'); }
      item.addEventListener('click', (e) => { e.stopPropagation(); this._choose(it, item, true); });
      el.appendChild(item);
      return item;
    });
    return els;
  }

  open() {
    const items = this.itemsFn();
    const els = this._build(this.menu, items);
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.levels = [{ el: this.menu, items, els, current: 0, parent: null }];
    this._focus(0);
  }

  close(refocus = true) {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.menu.replaceChildren();
    this.levels = [];
    this.button.setAttribute('aria-expanded', 'false');
    if (refocus) this.button.focus();
  }

  get level() { return this.levels[this.levels.length - 1]; }
  // The open items, for the checks and for callers that look at the menu.
  get items() { return this.level ? this.level.items : []; }

  _focus(i) {
    const level = this.level, n = level.els.length;
    if (!n) return;
    level.current = ((i % n) + n) % n;
    level.els[level.current].focus();
  }

  _openSub(it, item) {
    const el = document.createElement('div');
    el.setAttribute('role', 'menu');
    el.className = 'menu submenu';
    el.setAttribute('aria-label', it.label);
    item.insertAdjacentElement('afterend', el);
    item.setAttribute('aria-expanded', 'true');
    const items = typeof it.items === 'function' ? it.items() : it.items;
    const els = this._build(el, items);
    this.levels.push({ el, items, els, current: 0, parent: item });
    this._focus(Math.max(0, items.findIndex((x) => x.checked === true)));
  }
  _closeSub() {
    if (this.levels.length < 2) return;
    const level = this.levels.pop();
    level.parent.setAttribute('aria-expanded', 'false');
    level.parent.focus(); // (first: taking away the item that has the focus would count as leaving the menu)
    level.el.remove();
  }

  // Enter or a click (close: true) or Space (close: false) on an item.
  _choose(it, item, close) {
    // a click on an item of a menu under an open submenu: that submenu closes first
    while (this.level && !this.level.els.includes(item)) this._closeSub();
    if (!this.level) return;
    this.level.current = this.level.els.indexOf(item);
    if (it.disabled) { if (close) this.close(true); return; }
    if (it.items) { if (item.getAttribute('aria-expanded') === 'true') return; this._openSub(it, item); return; }
    if (typeof it.checked === 'boolean' && !close) { // Space on a choice: chosen, and the menu stays open
      it.run();
      const level = this.level;
      level.items.forEach((x, k) => { if (typeof x.checked === 'boolean') { x.checked = x === it; level.els[k].setAttribute('aria-checked', x === it ? 'true' : 'false'); } });
      return;
    }
    this.close(true);
    it.run();
  }

  _keydown(e) {
    const level = this.level;
    if (!level) return;
    const it = level.items[level.current], item = level.els[level.current];
    switch (e.key) {
      case 'ArrowDown': this._focus(level.current + 1); break;
      case 'ArrowUp': this._focus(level.current - 1); break;
      case 'Home': this._focus(0); break;
      case 'End': this._focus(-1); break;
      case 'ArrowRight': if (it && it.items && !it.disabled) this._openSub(it, item); break;
      case 'ArrowLeft': this._closeSub(); break;
      case 'Escape': this.close(true); break;
      case 'Enter': if (it) this._choose(it, item, true); break;
      case ' ': if (it) this._choose(it, item, typeof it.checked !== 'boolean'); break;
      case 'Tab': this.close(false); return;
      default: return;
    }
    e.preventDefault(); e.stopPropagation();
  }
}

// ---- Dialogs ------------------------------------------------------------
// Every window is an HTML dialog opened as modal. Its title is a level 2
// heading, OK and Cancel come last, Escape works as Cancel. When it closes,
// focus goes back to the control that opened it.

let dialogCounter = 0;

// headingLevel 1: a window that is read like a page (the help viewer): its title is a level 1 heading that can
// take the focus, so reading starts at the top.
export function buildDialog(title, { role = 'dialog', description = '', headingLevel = 2 } = {}) {
  const d = document.createElement('dialog');
  d.id = `dialog-${++dialogCounter}`;
  d.setAttribute('role', role);
  d.setAttribute('aria-labelledby', `${d.id}-title`);
  const h = document.createElement(headingLevel === 1 ? 'h1' : 'h2');
  if (headingLevel === 1) h.tabIndex = -1;
  h.id = `${d.id}-title`;
  h.textContent = title;
  d.appendChild(h);
  if (description) {
    const p = document.createElement('p');
    p.id = `${d.id}-desc`;
    p.textContent = description;
    d.appendChild(p);
    d.setAttribute('aria-describedby', p.id);
  }
  const body = document.createElement('div');
  body.className = 'dialog-body';
  d.appendChild(body);
  // Each modal dialog carries its own pair of live regions at its end.
  const live = document.createElement('div');
  live.innerHTML = '<div class="live-polite visually-hidden" aria-live="polite"></div><div class="live-assertive visually-hidden" aria-live="assertive"></div>';
  d.appendChild(live);
  document.body.appendChild(d);
  return { dialog: d, body };
}

// Open a dialog and resolve with a result when it closes. `setup` receives
// a `done(result)` function and returns the element to focus first.
export function openDialog(title, setup, { role, description, mustAnswer = false, headingLevel = 2 } = {}) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    // (a list rebuilt while the window was open: focus goes back to the list, on its current item)
    const openerList = opener && opener.closest ? opener.closest('[role=listbox]') : null;
    const { dialog, body } = buildDialog(title, { role, description, headingLevel });
    let finished = false;
    // (the activity log keeps which windows opened and closed, and what a message window said: area 9)
    const tell = (opened) => { try { document.dispatchEvent(new CustomEvent('mf:window', { detail: { opened, title, description: opened && role === 'alertdialog' ? description || '' : '' } })); } catch (e) { /* never in the way */ } };
    const done = (result) => {
      if (finished) return; finished = true;
      dialog.close();
      dialog.remove();
      tell(false);
      if (opener && document.contains(opener)) opener.focus();
      else if (openerList && document.contains(openerList)) openerList.focus();
      resolve(result);
    };
    if (mustAnswer) {
      dialog.setAttribute('closedby', 'none');
      dialog.addEventListener('cancel', (e) => e.preventDefault());
      dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.preventDefault(); });
    } else {
      dialog.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    }
    const first = setup(body, done, dialog);
    // Enter in a text box or a number box presses the window's main button (OK), as in every Windows window. (A
    // window that handles Enter itself has already done so by the time the key arrives here.)
    dialog.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const box = e.target;
      if (!box || box.tagName !== 'INPUT' || box.type !== 'text') return;
      const main = dialog.querySelector('.button-row button.primary');
      if (!main || main.getAttribute('aria-disabled') === 'true') return;
      e.preventDefault();
      main.click();
    });
    dialog.showModal();
    if (first) first.focus();
    tell(true);
  });
}

// Buttons row: OK (default, filled) and Cancel, last in the Tab order.
export function buttonRow(body, buttons) {
  const row = document.createElement('div');
  row.className = 'button-row';
  const els = buttons.map(({ label, run, primary }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (primary) b.classList.add('primary');
    b.addEventListener('click', run);
    row.appendChild(b);
    return b;
  });
  body.appendChild(row);
  return els;
}

// A Yes or No question: an alertdialog titled "Musician Forge" whose text is
// its description, with focus on Yes (or on No when asked). Escape is No.
export function askYesNo(text, { focusNo = false, cancel = false, mustAnswer = false } = {}) {
  return openDialog('Musician Forge', (body, done) => {
    const buttons = [
      { label: 'Yes', run: () => done('yes'), primary: true },
      { label: 'No', run: () => done('no') },
    ];
    if (cancel) buttons.push({ label: 'Cancel', run: () => done(null) });
    const els = buttonRow(body, buttons);
    return focusNo ? els[1] : els[0];
  }, { role: 'alertdialog', description: text, mustAnswer }).then((r) => (r === null && !cancel ? 'no' : r));
}

// A message window with one OK button; its text is read when it opens.
export function showMessage(text, title = 'Musician Forge') {
  return openDialog(title, (body, done) => buttonRow(body, [{ label: 'OK', run: () => done(true), primary: true }])[0],
    { role: 'alertdialog', description: text });
}

// Form helpers. Labels come before controls, as on Windows.
export function field(body, label, control, { hint } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const l = document.createElement('label');
  l.textContent = label;
  control.id ||= `ctl-${++dialogCounter}`;
  l.id = `${control.id}-label`;
  if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(control.tagName)) l.htmlFor = control.id;
  else control.setAttribute('aria-labelledby', l.id);
  wrap.appendChild(l);
  wrap.appendChild(control);
  if (hint) { const h = document.createElement('div'); h.className = 'hint'; h.id = `${control.id}-hint`; h.textContent = hint; wrap.appendChild(h); control.setAttribute('aria-describedby', h.id); }
  body.appendChild(wrap);
  return control;
}
export function textBox(value = '') { const i = document.createElement('input'); i.type = 'text'; i.value = value; return i; }
export function checkBox(body, label, checked) {
  const wrap = document.createElement('div');
  wrap.className = 'check';
  const c = document.createElement('input'); c.type = 'checkbox'; c.checked = !!checked; c.id = `ctl-${++dialogCounter}`;
  const l = document.createElement('label'); l.htmlFor = c.id; l.textContent = label;
  wrap.appendChild(c); wrap.appendChild(l);
  body.appendChild(wrap);
  return c;
}
export function select(options, value) {
  const s = document.createElement('select');
  options.forEach(([v, text]) => { const o = document.createElement('option'); o.value = String(v); o.textContent = text; s.appendChild(o); });
  if (value !== undefined) s.value = String(value);
  return s;
}

// A slider: the browser's range control, spoken in words through
// aria-valuetext. Arrows step by 1, Page Up and Down by 10.
export function slider(min, max, value, valueText) {
  const r = document.createElement('input');
  r.type = 'range'; r.min = String(min); r.max = String(max); r.value = String(value); r.step = '1';
  const update = () => r.setAttribute('aria-valuetext', valueText(Number(r.value)));
  update();
  r.addEventListener('input', update);
  r.addEventListener('keydown', (e) => {
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      r.value = String(Math.max(min, Math.min(max, Number(r.value) + (e.key === 'PageUp' ? 10 : -10))));
      update(); r.dispatchEvent(new Event('input'));
    }
  });
  return r;
}

// A number box: a plain text box marked as a spin button with its range.
// Up and Down step it, Page Up and Page Down by ten steps, and typing a
// number works. step: the size of one step. places: how many decimals it
// keeps (as Windows' decimal boxes: 2.5, never 2.50). unit: said after the
// value ("2.5 seconds", "1 second").
export function numberBox(min, max, value, { decimals = false, step = 1, places = null, unit = '' } = {}) {
  const i = document.createElement('input');
  const show = (v) => {
    if (places === null) return decimals ? String(v) : String(Math.round(v));
    if (places === 0) return String(Math.round(v));
    const text = Number(v).toFixed(places).replace(/0+$/, '').replace(/\.$/, '');
    return text === '-0' || text === '' ? '0' : text;
  };
  i.type = 'text'; i.inputMode = 'decimal'; i.value = show(value);
  i.setAttribute('role', 'spinbutton');
  i.setAttribute('aria-valuemin', String(min)); i.setAttribute('aria-valuemax', String(max));
  // (as Windows reads the box before a step: a decimal box as Python's float, a whole-number box as Python's int: ui/common.py)
  const parse = places !== null ? parseDecimal : decimals ? parseNumber : parseWhole;
  const sync = () => {
    const v = parse(i.value);
    if (v !== null) i.setAttribute('aria-valuenow', String(v)); else i.removeAttribute('aria-valuenow');
    if (unit) {
      const text = i.value.trim().replace(',', '.');
      if (v !== null) i.setAttribute('aria-valuetext', `${text} ${(text === '1' || text === '-1') && /^[A-Za-z]+s$/.test(unit) ? unit.slice(0, -1) : unit}`); else i.removeAttribute('aria-valuetext');
    }
  };
  sync();
  i.addEventListener('input', sync);
  i.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const steps = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : e.key === 'PageUp' ? 10 : e.key === 'PageDown' ? -10 : 0;
    if (!steps) return;
    e.preventDefault();
    let v = parse(i.value); if (v === null) v = min;
    v = Math.max(min, Math.min(max, Math.round((v + steps * step) * 1e6) / 1e6));
    i.value = show(v);
    sync(); i.dispatchEvent(new Event('input'));
  });
  i.setValue = (v) => { i.value = show(v); sync(); };
  return i;
}
export function parseNumber(text) {
  const t = String(text).trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}
// What Windows' whole-number boxes take (ui/common.py, NumberField, which asks Python's int): "+5" is a whole number, "5.0" is not.
export function parseWhole(text) {
  const t = String(text).trim();
  return /^[+-]?\d+$/.test(t) ? Number(t) : null;
}
// What Windows' decimal boxes take (ui/common.py, DecimalField, which asks Python's float): "+5", ".5" and "5." too.
export function parseDecimal(text) {
  const t = String(text).trim().replace(',', '.');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null;
}

// What a number box holds, checked as Windows' number boxes check it (ui/common.py, NumberField and DecimalField),
// with their words said beside the box: "Bar needs a whole number from 1 to 9999", "Beat needs a number from 1 to
// 32.99". label: the box's label. Returns the number, or null after marking the box.
export function wholeNumberIn(box, label, low, high) {
  const x = parseWhole(box.value);
  if (x === null || x < low || x > high) { markInvalid(box, `${label} needs a whole number from ${low} to ${high}`); return null; }
  return x;
}
// places: how many decimals the box keeps (the number is rounded to them, as on Windows).
export function numberIn(box, label, low, high, places = 2) {
  const text = String(box.value).trim().replace(',', '.');
  const x = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : null;
  const show = (v) => { const t = Number(v).toFixed(places).replace(/0+$/, '').replace(/\.$/, ''); return t === '-0' || t === '' ? '0' : t; };
  if (x === null || x < low || x > high) { markInvalid(box, `${label} needs a number from ${show(low)} to ${show(high)}`); return null; }
  return Number(x.toFixed(places));
}

// Mark a box invalid with the Windows message linked to it.
export function markInvalid(box, message) {
  box.setAttribute('aria-invalid', 'true');
  let m = box.parentElement.querySelector('.error');
  if (!m) { m = document.createElement('div'); m.className = 'error'; m.id = `${box.id}-error`; box.parentElement.appendChild(m); }
  m.textContent = message;
  box.setAttribute('aria-describedby', m.id);
  box.focus(); box.select?.();
}
export function clearInvalid(box) { box.removeAttribute('aria-invalid'); box.parentElement.querySelector('.error')?.remove(); }

// Marks a control unavailable: still in the Tab order, with its reason.
export function setUnavailable(el, reason) {
  if (reason) { el.setAttribute('aria-disabled', 'true'); el.dataset.reason = reason; }
  else { el.removeAttribute('aria-disabled'); delete el.dataset.reason; }
  // The reason is the control's description, read once on focus after "unavailable", and shown under it.
  if (!el.id || !el.closest('dialog')) return;
  let note = document.getElementById(`${el.id}-reason`);
  if (reason) {
    if (!note) { note = document.createElement('div'); note.className = 'hint reason'; note.id = `${el.id}-reason`; (el.closest('.field, .check') || el).after(note); }
    note.textContent = `Unavailable: ${reason}`;
    const d = (el.getAttribute('aria-describedby') || '').split(' ').filter((x) => x && x !== note.id);
    el.setAttribute('aria-describedby', [...d, note.id].join(' '));
  } else if (note) {
    note.remove();
    const d = (el.getAttribute('aria-describedby') || '').split(' ').filter((x) => x && x !== `${el.id}-reason`);
    if (d.length) el.setAttribute('aria-describedby', d.join(' ')); else el.removeAttribute('aria-describedby');
  }
}

// aria-disabled only tells the screen reader, so the page itself keeps an
// unavailable combo box, slider, check box or button from changing: the keys
// and presses that would change it are cancelled, and the reason is said.
export function blockWhenUnavailable(el, say) {
  const off = () => el.getAttribute('aria-disabled') === 'true';
  el.addEventListener('keydown', (e) => {
    if (!off() || e.ctrlKey || e.altKey || e.metaKey) return;
    if (['Tab', 'Escape', 'F6', 'Shift', 'Control', 'Alt'].includes(e.key) || /^F\d+$/.test(e.key)) return;
    if (e.key === 'Enter' && el.tagName !== 'BUTTON' && el.type !== 'checkbox') return;
    e.preventDefault(); e.stopPropagation();
    if (say && el.dataset.reason && !e.repeat) say(`Unavailable: ${el.dataset.reason}`);
  }, true);
  for (const type of ['mousedown', 'click', 'pointerdown']) el.addEventListener(type, (e) => { if (off()) { e.preventDefault(); e.stopPropagation(); if (type === 'click' && say && el.dataset.reason) say(`Unavailable: ${el.dataset.reason}`); } }, true);
}
