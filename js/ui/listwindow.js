// Every list window works the same way (area 10): a modal dialog whose title
// is its level 2 heading, a label, the list box with focus on its first or
// current item, the Windows buttons in their order, then Undo, Redo and
// Close, and the hint text linked to the list as its description.
//
// Keys in the list: Enter does the main action, Delete removes after asking,
// Space toggles or plays where Windows does, Control+Up and Control+Down
// move, Alt+A adds, Control+Z and Control+Y undo and redo inside the window.

import { ListBox, openDialog, buttonRow, setUnavailable } from './widgets.js';

// spec: { title, label, hint, items(): string[], current(): index,
//   buttons: [{ label, key, run(index), unavailable(index): the reason, or '' }], say(text): speaks,
//   onEnter(index), onDelete(index),
//   onEnterEmpty(): Enter on an empty list, in the windows where Windows adds then (Automation, a lane's points, the Chord track),
//   onSpace(index), onMoveUp(index), onMoveDown(index), onAdd(), onUndo(), onRedo(),
//   stillOpen(): boolean (false closes the window after an undo),
//   afterList(body): more controls between the list and the buttons (the Event list's check box),
//   onMove(index): the list went to another item by the arrow keys or a click (not after a command),
//   altKeys: { I: run(index) }: more Alt keys that work anywhere in the window, as Alt+A does,
//   inPlace: true for a long list: after a command its lines change where they are, and only the line the list is
//     on is read again, when its words changed or the list moved }
// Each button's run may return a new index to land on, 'keep' to leave the focus on the button, or { index, keep }
// for both. After a change the list is rebuilt on the item it was on and the screen reader reads it once.
// gate.wait(): a promise to wait for before a command runs, or null (the page sets it: js/app.js).
export const gate = { wait: () => null };

export function listWindow(spec) {
  return openDialog(spec.title, (body, done, dialog) => {
    const p = document.createElement('p'); p.textContent = spec.label; body.appendChild(p);
    const el = document.createElement('div'); el.id = `${dialog.id}-list`;
    el.setAttribute('aria-label', spec.label);
    body.appendChild(el);
    // (the hint may change with what the list holds: it is then a function, asked again after every command)
    const hintText = () => (typeof spec.hint === 'function' ? spec.hint() : spec.hint || '');
    const hint = document.createElement('p'); hint.className = 'hint'; hint.id = `${dialog.id}-hint`; hint.textContent = hintText();
    el.setAttribute('aria-describedby', hint.id);
    const lb = new ListBox(el, {
      emptyText: spec.empty || 'Nothing here yet',
      onActivate: (i) => { if (!lb.empty && spec.onEnter) run(() => spec.onEnter(i)); else if (lb.empty && spec.onEnterEmpty) run(() => spec.onEnterEmpty()); return true; },
      onKey: (e, i) => {
        const alt = altCommand(e);
        if (alt) { if (!e.repeat) run(() => alt(lb.empty ? undefined : i)); return true; }
        if (e.key === 'Delete' && !e.repeat && !lb.empty && spec.onDelete) { run(() => spec.onDelete(i)); return true; }
        if (e.key === ' ' && !lb.empty && spec.onSpace) { run(() => spec.onSpace(i)); return true; }
        if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowUp' && spec.onMoveUp && !lb.empty) { run(() => spec.onMoveUp(i)); return true; }
        if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowDown' && spec.onMoveDown && !lb.empty) { run(() => spec.onMoveDown(i)); return true; }
        if (spec.onListKey && spec.onListKey(e, i, after) === true) return true;
        return false;
      },
    });
    if (spec.onMove) lb.onChange = (i) => spec.onMove(i);
    if (spec.afterList) spec.afterList(body);
    // Alt+A adds; a window may have more Alt keys (Alt+I imports in the Recordings window).
    function altCommand(e) {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
      const k = (e.key || '').toUpperCase();
      if (k === 'A' && spec.onAdd) return spec.onAdd;
      return (spec.altKeys && spec.altKeys[k]) || null;
    }
    let els = [];
    // A button that cannot work now stays in the Tab order, unavailable, and says why when pressed.
    const marks = () => (spec.buttons || []).forEach((b, k) => { if (b.unavailable && els[k]) setUnavailable(els[k], b.unavailable(lb.index) || ''); });
    const rebuild = (index) => {
      const items = spec.items();
      if (spec.inPlace) lb.showItems(items, index ?? lb.index); else lb.setItems(items, index ?? lb.index);
      marks(); const words = hintText(); if (hint.textContent !== words) hint.textContent = words;
    };
    // Runs a command, then rebuilds the list on the item it was on.
    const after = async (result) => {
      const r = await result;
      if (r === 'close') { done(true); return; }
      if (spec.stillOpen && !spec.stillOpen()) { done(true); return; }
      const both = r && typeof r === 'object' ? r : null;
      const index = both ? both.index : r;
      rebuild(typeof index === 'number' ? index : undefined);
      const keep = r === 'keep' || !!(both && both.keep);
      if (document.activeElement && !el.contains(document.activeElement) && !keep) lb.focus();
    };
    // A command waits while the hits in a recording some rhythm player follows are still being found (gate.wait,
    // set by the page), so it never works from a player that has not heard its track yet. With nothing to wait
    // for it runs at once, exactly as before.
    function run(command) {
      const wait = gate.wait();
      return wait ? wait.then(() => after(command())) : after(command());
    }
    const buttons = (spec.buttons || []).map((b) => ({
      label: b.key ? `${b.label} (${b.key})` : b.label,
      run: () => {
        const why = b.unavailable ? b.unavailable(lb.index) : '';
        if (why) { if (spec.say) spec.say(`Unavailable: ${why}`); return; }
        const index = lb.index;
        run(() => b.run(index));
      },
    }));
    if (spec.onUndo) buttons.push({ label: 'Undo', run: () => run(() => spec.onUndo()) });
    if (spec.onRedo) buttons.push({ label: 'Redo', run: () => run(() => spec.onRedo()) });
    buttons.push({ label: 'Close', run: () => done(true) });
    els = buttonRow(body, buttons);
    els.forEach((b, k) => { b.id = `${dialog.id}-button-${k}`; });
    body.appendChild(hint);
    dialog.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.target.tagName !== 'INPUT') {
        const k = (e.key || '').toUpperCase();
        if (k === 'Z' && spec.onUndo) { e.preventDefault(); e.stopPropagation(); run(() => spec.onUndo()); }
        if (k === 'Y' && spec.onRedo) { e.preventDefault(); e.stopPropagation(); run(() => spec.onRedo()); }
      }
      const alt = altCommand(e);
      if (alt && !(e.target.tagName === 'INPUT' && e.target.type === 'text')) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) { const index = lb.empty ? undefined : lb.index; run(() => alt(index)); } }
    });
    rebuild(spec.current ? spec.current() : 0);
    return el;
  });
}
