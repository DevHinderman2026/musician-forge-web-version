// Where the instrument sounds come from.
//
// For each SoundFont, in order of preference:
//   1. the copy kept in this browser's private storage from an earlier visit;
//   2. the copy on this site, under instruments/ (served with the site);
//   3. for GeneralUser GS only, when the site does not carry it: a download
//      from its own home, offered to the user with its size, then kept in
//      private storage so it happens once (Russell's request of 28 October
//      2026).
//
// GeneralUser GS 2.0.3 is pinned to the same commit the Windows installer
// uses, so both versions play the very same file.

const GENERALUSER_COMMIT = '97049183643d5fc5a9322a69c5b09efb667c6c3a';

export const FONTS = [
  {
    file: 'GeneralUser-GS.sf2', title: 'GeneralUser GS', size: 32319396, bankOffset: 0, main: true,
    remote: [`https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/${GENERALUSER_COMMIT}/GeneralUser-GS.sf2`],
    sizeText: '32 megabytes',
  },
  { file: 'Musician-Forge-Kits-v3.sf2', title: "Musician Forge's own kits", bankOffset: 0 },
];

export const ENGINE_FILES = ['sf2.js', 'fx.js', 'synth.js', 'effects.js', 'arp.js', 'limiter.js', 'core.js', 'worklet.js'];
