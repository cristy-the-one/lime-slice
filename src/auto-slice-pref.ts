import { prefs } from "./prefs.ts";

/** The gear's auto-slice switch is the user's preference, so it outlives a restart. Profiles and projects still carry their own. */
const AUTO_SLICE_KEY = "lime-slice-auto-slice";

export function loadAutoSlice(): boolean {
  try {
    return prefs.getBool(AUTO_SLICE_KEY);
  } catch {
    return true;
  }
}

/** Slice at once after each change: chosen by hand for quick feedback, off unless it is. It is never in a profile or a project. */
const AT_ONCE_KEY = "lime-slice-at-once";

export function loadSliceAtOnce(): boolean {
  try {
    return prefs.getBool(AT_ONCE_KEY);
  } catch {
    return false;
  }
}

export function saveSliceAtOnce(on: boolean) {
  try {
    prefs.setBool(AT_ONCE_KEY, on);
  } catch {
    // As below.
  }
}

export function saveAutoSlice(on: boolean) {
  try {
    prefs.setBool(AUTO_SLICE_KEY, on);
  } catch {
    // Storage can be off; the switch still works for this session.
  }
}
