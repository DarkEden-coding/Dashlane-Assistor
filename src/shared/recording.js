// Recorded login flows. Pure functions over a per-site record:
//
// site = {
//   version: 2,
//   paused: boolean,             // stop replaying on this site
//   recordingId: string|null,    // recording session that last wrote this site
//   username: string|null,       // identifier typed during the recording (the only field value ever stored)
//   stats: {auto},               // replayed clicks, shown in the popup
//   steps: { [sig]: {
//     description: string,
//     title: string, path: string,               // display parts of the description
//     action: Descriptor,                        // what was clicked on this screen
//     toggles: { [checkboxKey]: {label, checked} },  // "keep me signed in" state when it was clicked
//     recordedAt: number,
//     lastAutoAt: number,
//     autoCount: number,                         // times we replayed this step
//   } },
// }
//
// A recording session = { id, tabId, tabIds, startedAt }, stored once for the whole extension.
// `tabId` is where Record was pressed; `tabIds` adds the sign-in popups it opened since.
// Every frame of those tabs writes the screens it sees into its own origin's site record,
// so a flow that hops from the app to its identity provider is recorded on both.
(function (root) {
  'use strict';

  const load = (name) => (typeof module === 'object' ? require(`./${name}.js`) : root.DA[name]);
  const config = load('config');

  const SITE_VERSION = 2;

  function emptySite() {
    return { version: SITE_VERSION, paused: false, recordingId: null, username: null, steps: {}, stats: { auto: 0 } };
  }

  /** Stored site in the current format; anything older (the streak learner's data) starts empty. */
  function upgradeSite(value) {
    return value && value.version === SITE_VERSION ? { ...emptySite(), ...value } : emptySite();
  }

  function isWithin(at, now, windowMs) {
    return typeof at === 'number' && now - at < windowMs;
  }

  /** True if the recording session covers `tabId` and hasn't timed out. */
  function isRecordingTab(recording, tabId, now) {
    if (!recording || !isWithin(recording.startedAt, now, config.RECORDING_MAX_MS)) return false;
    return (recording.tabIds || [recording.tabId]).includes(tabId);
  }

  /**
   * The user clicked `action` on screen `sig` during recording `recordingId`.
   * The first action of a new recording replaces whatever this site had recorded before.
   */
  function recordAction(site, { recordingId, sig, description, title, path, action, toggles = [], username = null, now }) {
    const next = structuredClone(site);
    if (next.recordingId !== recordingId) {
      next.recordingId = recordingId;
      next.steps = {};
      next.username = null;
    }
    next.steps[sig] = {
      description,
      title,
      path,
      action,
      toggles: Object.fromEntries(toggles.map(({ key, label, checked }) => [key, { label, checked }])),
      recordedAt: now,
      lastAutoAt: 0,
      autoCount: 0,
    };
    if (username) next.username = username;
    return next;
  }

  /** We replayed the recorded action at `sig`. */
  function applyAutoAction(site, sig, now) {
    const next = structuredClone(site);
    next.stats = { auto: 0, ...next.stats };
    next.stats.auto += 1;
    const step = next.steps[sig];
    if (step) {
      step.lastAutoAt = now;
      step.autoCount = (step.autoCount || 0) + 1;
    }
    return next;
  }

  function forgetStep(site, sig) {
    const next = structuredClone(site);
    delete next.steps[sig];
    return next;
  }

  /** Recorded, and not already replayed moments ago (a screen that comes straight back is usually an error). */
  function canReplay(step, now) {
    return Boolean(step && step.action) && !isWithin(step.lastAutoAt, now, config.LOOP_WINDOW_MS);
  }

  /** A signature without its URL path part: "heading|fields[|b:labels]". */
  const withoutPath = (sig) => sig.slice(sig.indexOf('|') + 1);

  /**
   * The recorded step for screen `sig`. The same screen often shows up under several paths
   * (an identity provider serves one sign-in screen for every app it fronts), so when nothing
   * was recorded for this exact path, a single recorded step with the same heading and fields is used.
   * @returns {string|null} the recorded step's signature
   */
  function findStepSig(site, sig) {
    if (site.steps[sig]) return sig;
    const loose = withoutPath(sig);
    if (/^\|*(b:)?$/.test(loose)) return null; // no heading, fields or labels: too vague to match across paths
    const matches = Object.keys(site.steps).filter((key) => withoutPath(key) === loose);
    return matches.length === 1 ? matches[0] : null;
  }

  /** @returns {{key: string, checked: boolean}[]} */
  function recordedToggles(step) {
    return Object.entries((step && step.toggles) || {}).map(([key, toggle]) => ({ key, checked: toggle.checked }));
  }

  const api = {
    SITE_VERSION,
    emptySite,
    upgradeSite,
    isRecordingTab,
    recordAction,
    applyAutoAction,
    forgetStep,
    canReplay,
    findStepSig,
    recordedToggles,
  };

  if (typeof module === 'object') module.exports = api;
  else (root.DA = root.DA || {}).recording = api;
})(globalThis);
