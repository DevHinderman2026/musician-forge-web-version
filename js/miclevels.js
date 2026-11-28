// What the microphone test and a finished recording say about how loud the microphone was: a port of the Windows
// audiotracks.py (peak_db, describe_level, recording_warning) and audio.py (quiet_level, looks_like_bluetooth). The
// levels and the thresholds are the Windows ones, and so are the words of Windows 0.9.15, which point to Musician
// Forge's own Microphone level (js/micsetup.js). Where Windows names its own settings windows, the words name the
// browser and the computer instead.

export const NOISE_GATE_DB = -80.0; // quieter than this between sounds: the background has been taken away
const BLUETOOTH_WORDS = ['bluetooth', 'hands-free', 'handsfree', 'airpods', ' buds', 'bt '];

// A level from 0 to 1 in decibels below full scale (full volume is 0 dB).
export function peakDb(peak) { return 20.0 * Math.log10(Math.max(Number(peak), 1e-9)); }

// Python's "{:.0f}": halves go to the even number.
function whole(x) {
  const r = Math.round(x);
  return String(Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r);
}

// The level between sounds during the microphone test: the quietest tenth of its pieces (0 to 1), or null if too
// little was heard. levels: the level of each piece (root mean square).
export function quietLevel(levels) {
  if (!levels || levels.length < 10) return null;
  const sorted = Float64Array.from(levels).sort();
  const at = (sorted.length - 1) * 0.1, low = Math.floor(at), high = Math.min(sorted.length - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

// What the microphone test says, from the loudest level it heard (0 to 1), how much sound arrived, and, when
// known, the level between sounds (quiet, 0 to 1): near silence there means the browser or the computer removes
// background noise, which also eats held notes and instruments.
export function describeLevel(peak, framesHeard, quiet = null) {
  if (framesHeard <= 0) return 'No sound arrived from the microphone. Check that it is connected, and chosen in Audio settings.';
  if (peak <= 0.0) {
    return 'The microphone sent complete silence. The browser or the computer may be blocking it: check that this site may use the '
      + "microphone in the browser's site settings, and that the computer's privacy settings let the browser use the microphone.";
  }
  const level = `${whole(peakDb(peak))} dB`.replace('-0 dB', '0 dB');
  let text;
  if (peak >= 0.99) text = `Too loud: it reached full volume (${level}) and will sound distorted. Move back, or turn the Microphone level down.`;
  else if (peak < 0.003) text = `Very quiet: the loudest sound was ${level}. Set the microphone level makes it louder while you sing, or move closer.`;
  else if (peak < 0.03) text = `Quiet: the loudest sound was ${level}. Recording works, but a bit louder would be better: Set the microphone level sets it while you sing.`;
  else text = `Good level: the loudest sound was ${level}.`;
  if (quiet !== null && peak >= 0.03 && peakDb(quiet) < NOISE_GATE_DB) {
    text += ` Between sounds the microphone went almost completely silent (${whole(peakDb(quiet))} dB), so the browser or the computer `
      + 'seems to be removing background noise, which can also cut held notes. Keep Raw microphone sound on in Audio settings; if it is '
      + "on already, look for noise suppression or audio enhancements for this microphone in the computer's sound settings and turn them off.";
  }
  return text;
}

// Something to say about a finished recording that sounds wrong, or '' if it sounds fine. peak: its loudest level.
export function recordingWarning(peak, frames) {
  if (!frames) return '';
  if (peak <= 0.0) return 'The recording is silent. The browser or the computer may be blocking the microphone; Options, Audio settings has a microphone test.';
  if (peak < 0.003) return 'The recording is very quiet. Options, Audio settings, Set the microphone level makes the microphone louder.';
  if (peak >= 0.999) return 'The recording reached full volume in places and may sound distorted.';
  return '';
}

// A guess from the device's name: Bluetooth adds a fifth of a second or more of delay.
export function looksLikeBluetooth(name) {
  const text = ` ${String(name || '').toLowerCase()} `;
  return BLUETOOTH_WORDS.some((word) => text.includes(word));
}
