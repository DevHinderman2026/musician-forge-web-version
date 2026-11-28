// The help viewer, About, and Contact and reporting problems (areas 8 and 9). The viewer is a window whose title is
// a level 1 heading that takes the focus, so reading starts at the top; then a Contents list on a page with four or
// more sections, the text with real headings and lists, a link that opens the same page in a new tab, and Close.

import { openDialog, buttonRow } from './widgets.js';
import * as H from '../help.js';
import { fillHelp, copyText } from '../helpdom.js';

const COPY_FAILED = 'The browser did not allow copying.';
const el = (tag, text) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; };
const heading = (dialog) => dialog.querySelector('h1');

// A help page by its key in H.PAGES. context.rightNow: what the chord strips play right now.
export function helpViewer(key, context = {}) {
  const page = H.PAGES[key];
  return openDialog(page.title, (body, done, dialog) => {
    fillHelp(body, page.html(context), { inPage: true });
    const p = el('p'), link = el('a', 'Open this page in a new tab');
    link.href = `help.html?page=${key}`; link.target = '_blank'; link.rel = 'noopener';
    p.appendChild(link); body.appendChild(p);
    buttonRow(body, [{ label: 'Close', run: () => done(true) }]);
    return heading(dialog);
  }, { headingLevel: 1 });
}

// About: the version and the technical details, one per line, with a button that copies them for an email.
export async function aboutViewer(app) {
  const lines = await app.aboutLines();
  return openDialog('About Musician Forge Web Edition', (body, done, dialog) => {
    const text = el('div'); text.className = 'help-text';
    for (const line of lines) text.appendChild(el('p', line));
    body.appendChild(text);
    buttonRow(body, [
      { label: 'Copy these details', run: async () => app.announcer.say(await copyText(lines.join('\n')) ? 'Copied the details.' : COPY_FAILED, 'pressed') },
      { label: 'Close', run: () => done(true) },
    ]);
    return heading(dialog);
  }, { headingLevel: 1 });
}

// The Contact text and its buttons, the same on the site's Contact page and in the viewer. viewer: true inside
// the workstation, where a link must not leave the open project (it opens in a new tab and says so).
export function fillContact(into, app, { viewer = false } = {}) {
  const say = (text) => app.announcer.say(text, 'pressed');
  into.appendChild(el('p', H.CONTACT_INTRO));
  const mail = el('p'), address = el('a', H.CONTACT_EMAIL);
  address.href = `mailto:${H.CONTACT_EMAIL}`;
  mail.appendChild(address); into.appendChild(mail);
  buttonRow(into, [{ label: 'Copy the email address', run: async () => say(await copyText(H.CONTACT_EMAIL) ? 'Email address copied' : `${COPY_FAILED} The address is ${H.CONTACT_EMAIL}.`) }]);
  into.appendChild(el('h2', H.REPORT_HEADING));
  const list = el('ul');
  for (const item of H.REPORT_LIST) list.appendChild(el('li', item));
  into.appendChild(list);
  into.appendChild(el('p', H.REPORT_NOTE));
  const guide = el('p'), link = el('a', viewer ? 'Guide for testers (opens in a new tab)' : 'Guide for testers');
  link.href = 'help.html?page=testers';
  if (viewer) { link.target = '_blank'; link.rel = 'noopener'; }
  guide.appendChild(link); into.appendChild(guide);
  buttonRow(into, [
    { label: 'Copy a problem report', run: async () => say(await copyText(await app.problemReport()) ? 'Copied the problem report. Paste it into your email.' : `${COPY_FAILED} Use Save a problem report instead.`) },
    { label: 'Save a problem report', run: () => app.saveProblemReport() },
  ]);
}

// Contact and reporting problems, in the Help menu: the Contact page's text in a window, so the open project is
// never left.
export function contactViewer(app) {
  return openDialog('Contact and reporting problems', (body, done, dialog) => {
    fillContact(body, app, { viewer: true });
    const p = el('p'), link = el('a', 'Open this page in a new tab');
    link.href = 'index.html#contact'; link.target = '_blank'; link.rel = 'noopener';
    p.appendChild(link); body.appendChild(p);
    buttonRow(body, [{ label: 'Close', run: () => done(true) }]);
    return heading(dialog);
  }, { headingLevel: 1 });
}
