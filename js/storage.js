// Where the site keeps its files in this browser (area 7 and area 9). Everything lives in one folder of its own,
// musician-forge-web, inside the browser's private storage for this address. Pages published from the same GitHub
// account share that storage (to the browser, every GitHub Pages project site of one account is the same address),
// so the site never puts a file of its own at the top, where another page's files could collide with it.

export const STORE = 'musician-forge-web';

// The site's own folder, made on first use.
export async function storageRoot() {
  const top = await navigator.storage.getDirectory();
  return top.getDirectoryHandle(STORE, { create: true });
}

// A folder inside it: dirAt(['projects', id, 'Recordings']).
export async function dirAt(path, create = false) {
  let d = await storageRoot();
  for (const part of path) d = await d.getDirectoryHandle(part, { create });
  return d;
}

// A folder inside it that is there already: nothing is made, not the site's own folder either (the main page looks
// for the guitar packs without leaving anything behind). Throws when it is not there.
export async function existingDir(path) {
  let d = await (await navigator.storage.getDirectory()).getDirectoryHandle(STORE);
  for (const part of path) d = await d.getDirectoryHandle(part);
  return d;
}

// ---- Moving what versions before 0.13.0 kept ------------------------------------------------------------------------
// Until version 0.13.0 the site's files were at the top of the storage. They are moved into the site's own folder
// the first time a newer version opens the workstation: the projects with their recordings, the unsaved
// recordings, the instrument sounds, the settings, the recovery copy, and last the list of projects, so a move that
// was interrupted carries on at the next visit (the list at the top is what says there is still something to move).
// Only what is plainly this site's is touched: a list of projects beside a projects folder.
const OLD_FOLDERS = ['projects', 'unsaved', 'instruments'];
const OLD_FILES = ['settings.json', 'recovery.json', 'index.json'];

async function moveInto(handle, name, fromDir, toDir) {
  if (handle.kind === 'file') {
    if (typeof handle.move === 'function') {
      try { await handle.move(toDir, name); return; } catch (e) { /* this browser cannot move it: it is copied instead */ }
    }
    const file = await handle.getFile();
    const writable = await (await toDir.getFileHandle(name, { create: true })).createWritable();
    await writable.write(file);
    await writable.close();
    await fromDir.removeEntry(name);
    return;
  }
  const made = await toDir.getDirectoryHandle(name, { create: true });
  const inside = [];
  for await (const entry of handle.entries()) inside.push(entry);
  for (const [childName, child] of inside) await moveInto(child, childName, handle, made);
  await fromDir.removeEntry(name);
}

// Returns 'moved', 'none' (nothing of an older version is here) or 'failed' (something could not be moved; what
// was not moved is still where it was, and the next visit tries again).
export async function moveOldStorage() {
  let top;
  try { top = await navigator.storage.getDirectory(); } catch (e) { return 'none'; }
  try {
    const index = JSON.parse(await (await (await top.getFileHandle('index.json')).getFile()).text());
    await top.getDirectoryHandle('projects');
    if (!index || !Array.isArray(index.projects)) return 'none';
  } catch (e) { return 'none'; }
  try {
    const store = await top.getDirectoryHandle(STORE, { create: true });
    for (const name of OLD_FOLDERS) {
      let handle;
      try { handle = await top.getDirectoryHandle(name); } catch (e) { continue; }
      await moveInto(handle, name, top, store);
    }
    for (const name of OLD_FILES) {
      let handle;
      try { handle = await top.getFileHandle(name); } catch (e) { continue; }
      await moveInto(handle, name, top, store);
    }
    // (files an export was still writing: nothing in them is needed again)
    try { await top.removeEntry('exports', { recursive: true }); } catch (e) { /* none */ }
    return 'moved';
  } catch (e) {
    console.warn('The files of an older version could not all be moved', e);
    return 'failed';
  }
}
