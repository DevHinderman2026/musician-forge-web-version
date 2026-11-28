// The site's help pages (area 8): help.html shows the list of pages, and help.html?page=quick-start one of them.
// They are ordinary documents with one level 1 heading, readable on every device and in every browser, the ones
// the workstation does not support included. The text is the same text the help viewer in the workstation shows
// (js/help.js), so the two never differ.

import * as H from './help.js';
import { fillHelp } from './helpdom.js';

const $ = (id) => document.getElementById(id);
const body = $('help-body');
const key = new URLSearchParams(location.search).get('page');
const page = key && Object.prototype.hasOwnProperty.call(H.PAGES, key) ? H.PAGES[key] : null;

// (the same test the main page makes before it opens the workstation)
const ua = navigator.userAgent;
const mobile = /iPhone|Android/.test(ua) || (navigator.userAgentData && navigator.userAgentData.mobile) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const safari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox|CriOS|FxiOS/.test(ua) && navigator.vendor === 'Apple Computer, Inc.';
if (mobile || safari) $('device-note').hidden = false;

body.replaceChildren();
if (page) {
  document.title = `${page.title} - Musician Forge Web Edition`;
  $('help-title').textContent = page.title;
  $('all-pages-line').hidden = false;
  fillHelp(body, page.html({}));
  // a link to a section, from the Contents list or from another page: the reading starts at that heading
  const arrive = () => {
    const heading = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
    if (heading) { heading.focus(); heading.scrollIntoView({ block: 'start' }); }
  };
  window.addEventListener('hashchange', arrive);
  arrive();
} else {
  const intro = document.createElement('p');
  intro.textContent = `Musician Forge Web Edition, version ${H.VERSION}. Each page opens here, and the same pages are in the Help menu inside the workstation.`;
  const list = document.createElement('ul');
  for (const name of H.PAGE_ORDER) {
    const item = document.createElement('li'), link = document.createElement('a');
    link.href = `help.html?page=${name}`; link.textContent = H.PAGES[name].title;
    item.appendChild(link); list.appendChild(item);
  }
  const contact = document.createElement('p'), contactLink = document.createElement('a');
  contactLink.href = 'index.html#contact'; contactLink.textContent = 'Contact and reporting problems';
  contact.appendChild(contactLink);
  body.append(intro, list, contact);
}
