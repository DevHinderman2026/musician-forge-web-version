# Instrument files

The sound engine (js/engine) plays SoundFont files. It looks here first, so when these files are present the site serves them itself and nothing is downloaded from another site:

- GeneralUser-GS.sf2: GeneralUser GS 2.0.3 by S. Christian Collins, the General MIDI instruments, about 32 MB (under GitHub's 100 MB file limit). It is the same file Musician Forge for Windows installs, so both versions sound the same. Its licence is in GeneralUser-GS-LICENSE.txt.
- Musician-Forge-Kits-v3.sf2: Musician Forge's own drum kits (Forge Dubstep, House and Trap) and the Forge 808 bass, made by Musician Forge for Windows (forgekit.py).

When GeneralUser-GS.sf2 is missing here, js/engine/sources.js names where the page offers to download it from instead (its own home on GitHub), once, and it is then kept in the browser's private storage.
