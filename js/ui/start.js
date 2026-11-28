// The start screen, Choose a project (area 7): one Your projects list in
// place of Windows' Recent projects and Browse projects.

import { M } from '../messages.js';
import { ListBox, MenuButton, askYesNo, setUnavailable } from './widgets.js';
import { sizeText, savedText } from '../library.js';
import { VERSION } from '../help.js';

export class StartScreen {
  constructor(app) {
    this.app = app;
    this.el = document.getElementById('screen-start');
    const $ = (id) => document.getElementById(id);
    $('start-version').textContent = VERSION;
    this.list = new ListBox($('projects-list'), {
      typeAhead: true,
      emptyText: M.noProjectsItem,
      onActivate: (i) => { this._withProject(() => this.open(i)); return true; }, // (with none, Enter says so, as Windows' open_selected)
      onKey: (e, i) => { if (e.key === 'Delete' && !e.repeat && !this.list.empty) { this.delete(i); return true; } return false; },
    });
    this.buttons = { open: $('start-open'), copy: $('start-copy'), delete: $('start-delete'), openFile: $('start-open-file'), new: $('start-new'), close: $('start-close') };
    this.buttons.new.addEventListener('click', () => app.newProjectFromStart());
    this.buttons.open.addEventListener('click', () => this._withProject(() => this.open(this.list.index)));
    this.buttons.copy.addEventListener('click', () => this._withProject(() => app.saveCopyOf(this.entries[this.list.index].id)));
    this.buttons.delete.addEventListener('click', () => this._withProject(() => this.delete(this.list.index)));
    this.buttons.openFile.addEventListener('click', () => app.openFileFromComputer());
    this.buttons.close.addEventListener('click', () => app.closeWorkstation());
    this.storageLine = $('storage-line');
    new MenuButton($('start-help-menu'), () => app.helpItems(null));
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'F1' && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); app.helpItems(null)[e.shiftKey ? 1 : 0].run(); }
    });
  }

  _withProject(fn) { if (this.list.empty) this.app.announcer.say(M.noProjectsYet, 'pressed'); else fn(); }

  async show(focus = true) {
    const lib = this.app.library;
    this.entries = lib.list();
    this.list.setItems(this.entries.map((e) => `${e.name}, ${savedText(e.savedAt)}`));
    const none = !this.entries.length;
    for (const k of ['open', 'copy', 'delete']) setUnavailable(this.buttons[k], none ? M.noProjectsYet : '');
    const persisted = await lib.persisted();
    this.storageLine.textContent = M.storageLine(sizeText(lib.totalBytes()), persisted);
    document.title = 'Choose a project - Musician Forge';
    this.el.hidden = false;
    if (focus) {
      if (none) this.buttons.new.focus(); else this.list.focus();
      this.app.announcer.say(M.chooseProject, 'pressed');
    }
  }

  hide() { this.el.hidden = true; }

  async open(i) {
    const entry = this.entries[i];
    this.app.announcer.say(M.opening(entry.name), 'news');
    await this.app.openProject(entry.id);
  }

  async delete(i) {
    const entry = this.entries[i];
    if (await askYesNo(M.deleteProjectQuestion(entry.name), { focusNo: true }) !== 'yes') return;
    await this.app.library.delete(entry.id);
    await this.show(false);
    this.list.select(Math.min(i, Math.max(0, this.entries.length - 1)));
    this.app.announcer.say(M.deletedProject(entry.name), 'list');
  }
}
