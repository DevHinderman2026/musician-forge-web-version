// The two FreePats distorted electric guitar packs (the Windows packs.py): which files they are, how a downloaded
// one is checked and unpacked, and the words about them.
//
// Both are by FreePats and published under CC0 (public domain). They are big (about 440 and 390 megabytes once
// unpacked), so they are not on the site: a user downloads one from FreePats' own release page with a link on the
// main page, then adds the downloaded file there (decided 24 October 2026). The file is unpacked in the browser
// (js/sevenzip.js), checked by its exact size and by the CRC its archive stores, as the Windows edition checks it,
// and kept in the browser's private storage beside the other instrument sounds. Hammer, the guitar player, is
// offered only when both packs are added.
//
// This file is the packs' own facts and words. Adding one (identifying, unpacking and checking a chosen file) is
// js/packadd.js, which runs in a worker (js/packworker.js), so the page never loads the unpacking code.

export const PACKS = [
  {
    key: 'dist1', title: 'Distorted guitar 1', name: 'FSBS Electric Guitar Distorted 1',
    url: 'https://github.com/freepats/electric-guitar-FSBS-dist1/releases/download/2022-09-11/EGuitarFSBS-dist1-SF2-20220911.7z',
    archiveSize: 332579821, sf2Size: 438272296, sf2Crc: 0x06C359E7, bank: 40, file: 'FSBS-Electric-Guitar-Distorted-1.sf2',
    sizes: 'about 333 MB download, 438 MB once added',
  },
  {
    key: 'dist2', title: 'Distorted guitar 2', name: 'FSBS Electric Guitar Distorted 2',
    url: 'https://github.com/freepats/electric-guitar-FSBS-dist2/releases/download/2022-09-11/EGuitarFSBS-dist2-SF2-20220911.7z',
    archiveSize: 127358936, sf2Size: 392689320, sf2Crc: 0xBBAFC94B, bank: 41, file: 'FSBS-Electric-Guitar-Distorted-2.sf2',
    sizes: 'about 127 MB download, 393 MB once added',
  },
];
export const PACK_PAGE = 'https://freepats.zenvoid.org/ElectricGuitar/distorted-electric-guitar.html';
export const PACK_BANKS = PACKS.map((p) => p.bank);
// How a channel playing a pack is set up, as on Windows (fluid.py): the packs ring for half a second after a key is
// let go, which blurs fast chugs and muted notes, so their release is made about three times shorter (timecents);
// and they are recorded hot, so they play 6 dB quieter (centibels) and a band does not clip.
export const PACK_RELEASE = -2000;
export const PACK_ATTENUATION = 60;
// What a MIDI file's General MIDI Distortion Guitar becomes when the packs are here: Distorted guitar 2, as most
// Hammer styles use (session.py, IMPORTED_DISTORTION_GUITAR).
export const IMPORTED_GUITAR = [41, 0];
export const packByBank = (bank) => PACKS.find((p) => p.bank === bank) || null;
// The room the browser must have left for a pack: the unpacked SoundFont and a margin. (The downloaded file is
// read where the user keeps it and never copied into the browser's storage.)
export const ROOM_MARGIN = 100 * 1024 * 1024;

// Why a file was not added. kind: 'wrong-file' (not one of the packs), 'damaged', 'no-room' (this computer cannot
// hold it) or 'failed'. pack: which pack it was, when that could be told. detail: for the console.
export class PackProblem extends Error {
  constructor(kind, detail = '', pack = null) { super(detail || kind); this.kind = kind; this.detail = detail; this.pack = pack; }
}

// ---- The words (decided 24 October 2026) --------------------------------------------------------------------------
export const PACK_WORDS = {
  heading: 'Optional guitar sounds',
  intro: 'Hammer, the guitar player, sounds best with these two free guitar packs from FreePats. They are large, so they are optional. Hammer is available in the workstation only after both packs are added.',
  download: (pack) => `Download ${pack.title} (${pack.sizes})`,
  about: 'About these sounds and their license',
  add: 'Add a downloaded guitar pack',
  remove: (pack) => `Remove ${pack.title}`,
  // "Distorted guitar 1 is added. Distorted guitar 2 is not added yet."
  status: (states) => PACKS.map((pack) => {
    const state = states[pack.key] || {};
    if (state.added) return `${pack.title} is added.`;
    if (state.unusable) return `${pack.title} is not added: this ${computer()} could not hold it.`;
    return `${pack.title} is not added yet.`;
  }).join(' '),
  // the progress window while a pack is added
  addingTitle: 'Adding a guitar pack',
  adding: (pack) => `Adding ${pack ? pack.title : 'the guitar pack'}`,
  cancelled: 'Cancelled. Nothing was added.',
  // other: the pack that is still to add, or null when both are added now. elsewhere: the workstation is open in
  // another tab, which has loaded its instruments already
  added: (pack, other, elsewhere = false) => `${pack.title} added. ${other ? `${other.title} is not added yet.`
    : elsewhere ? 'Both guitar packs are added. The workstation is open in another tab: reload that tab, and Hammer, the guitar player, is available there.'
      : 'Both guitar packs are added: Hammer, the guitar player, is available in the workstation.'}`,
  alreadyAdded: (pack) => `${pack.title} is already added.`,
  removeQuestion: (pack) => `Remove ${pack.title} from this browser? To use it again you would add its downloaded file again.`,
  removed: (pack) => `${pack.title} removed. Hammer, the guitar player, is unavailable until both packs are added.`,
  cannotStore: 'This browser cannot keep files for the site here, so a guitar pack cannot be added.',
  failedHeading: 'Guitar pack could not be added',
  // what went wrong, in plain words. other: the pack still to add, when the one that failed is known and the other is not added
  failed: (problem, other) => {
    const pack = problem.pack, tail = pack && other ? ` You can add ${other.title} now.` : '';
    if (problem.kind === 'no-room') return `This ${computer()} does not have enough memory or storage space for ${pack ? pack.title : 'this guitar pack'}, so it cannot be used here. The files that were partly added have been deleted. Hammer, the guitar player, stays unavailable until both packs are added.${tail}`;
    if (problem.kind === 'damaged') return `${pack ? pack.title : 'This guitar pack file'} is damaged, so it was not added. Download it again and add the new file.${tail}`;
    if (problem.kind === 'wrong-file') return pack ? `This file is not ${pack.title} as FreePats publishes it, so it was not added. Download it again and add the new file.${tail}` : 'This file is not one of the two guitar packs, so nothing was added. Choose a file downloaded with one of the two links above.';
    return `${pack ? pack.title : 'The guitar pack'} could not be added. Nothing was changed.${tail}`;
  },
  // in the workstation
  hammerNote: "Hammer, the guitar player, needs the two optional guitar packs. Add them on the site's main page.",
  notLoaded: (pack) => `${pack.title} could not be loaded on this ${computer()} and has been removed. Hammer, the guitar player, is unavailable until it is added again.`,
  silentRegions: (count) => `This project has ${count} guitar player region${count === 1 ? '' : 's'}. ${count === 1 ? 'It is' : 'They are'} kept but silent until both guitar packs are added on the site's main page.`,
  silentSuffix: ', silent: needs guitar packs',
  // a track whose instrument is one of the packs', while the packs are not both added. also: said after the
  // sentence about guitar player regions
  silentTracks: (count, also = false) => (also
    ? `The notes on ${count} track${count === 1 ? ' that plays' : 's that play'} a guitar pack instrument are silent too.`
    : `This project has ${count} track${count === 1 ? ' that plays' : 's that play'} a guitar pack instrument. ${count === 1 ? 'It is' : 'They are'} silent until both guitar packs are added on the site's main page, or until you choose another instrument for ${count === 1 ? 'it' : 'them'}.`),
  // everything a project keeps silent, in one message: the guitar player regions, then the tracks with notes of their own
  silentWords: (regions, tracks) => [regions ? PACK_WORDS.silentRegions(regions) : '', tracks ? PACK_WORDS.silentTracks(tracks, regions > 0) : ''].filter(Boolean).join(' '),
};
// "Chromebook" on a Chromebook (recognised by CrOS in the browser's user agent), "computer" anywhere else.
export function computer() { return typeof navigator !== 'undefined' && /\bCrOS\b/.test(navigator.userAgent || '') ? 'Chromebook' : 'computer'; }
