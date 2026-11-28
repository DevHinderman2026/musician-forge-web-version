// A command refused in words (a limit reached, a region in the way): shown as it is, with nothing changed. The
// Windows version raises ValueError with the same words.
//
// kind: which of the song's limits refused it ('minutes', 'notes' or 'bars'), when one did, so a command can say
// it in its own words (Windows has the class TooLong for its one limit, the last bar). detail: what the check found.
export class Refusal extends Error {
  constructor(message, kind = null, detail = null) { super(message); this.kind = kind; this.detail = detail; }
}

// Run a change that ends in the project window's markChanged; if the song would then be past its limits (it has
// been put back by then), the caller gives its own words instead of the general refusal. Returns true when the
// change stands.
export function kept(run) {
  try { run(); return true; } catch (e) { if (e instanceof Refusal) return false; throw e; }
}
