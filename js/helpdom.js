// What the help viewer in the workstation and the site's help pages share (area 8): putting a help page's text in
// place, with a Contents list of links to its sections when it has four or more of them.

function slug(text, taken) {
  const base = `help-${String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section'}`;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

// Fill `into` with the text `html`. Every level 2 heading gets an id and can take the focus. inPage: true where a
// Contents link should move the focus to its heading without changing the page's address (the viewer); on the
// site's help pages the link is an ordinary link to the heading, and the page moves the focus when it arrives.
// Returns the section headings.
export function fillHelp(into, html, { inPage = false } = {}) {
  const text = document.createElement('div');
  text.className = 'help-text';
  text.innerHTML = html;
  const sections = [...text.querySelectorAll('h2')];
  const taken = new Set();
  for (const heading of sections) { heading.id = slug(heading.textContent, taken); heading.tabIndex = -1; }
  if (sections.length >= 4) {
    const nav = document.createElement('nav');
    nav.className = 'help-contents';
    const title = document.createElement('h2'); title.textContent = 'Contents'; title.id = slug('contents list', taken);
    nav.setAttribute('aria-labelledby', title.id);
    nav.appendChild(title);
    const list = document.createElement('ul');
    for (const heading of sections) {
      const item = document.createElement('li'), link = document.createElement('a');
      link.href = `#${heading.id}`; link.textContent = heading.textContent;
      if (inPage) link.addEventListener('click', (e) => { e.preventDefault(); heading.focus(); heading.scrollIntoView({ block: 'start' }); });
      item.appendChild(link); list.appendChild(item);
    }
    nav.appendChild(list);
    into.appendChild(nav);
  }
  into.appendChild(text);
  return sections;
}

// Copy text to the clipboard. Returns whether it worked. (The older way is tried where the browser refuses the
// newer one; its text box is put in the open window, since everything outside a window is out of reach.)
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* the older way */ }
  try {
    const back = document.activeElement;
    const box = document.createElement('textarea');
    box.value = text; box.setAttribute('readonly', ''); box.setAttribute('aria-hidden', 'true');
    box.style.position = 'fixed'; box.style.opacity = '0'; box.style.left = '-999px';
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    (dialogs.length ? dialogs[dialogs.length - 1] : document.body).appendChild(box);
    box.select();
    const done = document.execCommand('copy');
    box.remove();
    if (back && back.focus) back.focus();
    return !!done;
  } catch (e) { return false; }
}
