// The learning state machine. Pure functions over a per-site record:
//
// site = {
//   paused: boolean,             // stop auto actions on this site (learning continues)
//   threshold: number|null,      // per-site override of settings.threshold
//   username: Streak|null,       // learned identifier (the only field value ever stored)
//   lastAuto: {sig, at}|null,    // most recent auto action, for demotion
//   stats: {recorded, auto},     // counters shown in the popup
//   steps: { [sig]: {
//     description: string,
//     title: string, path: string,               // display parts of the description
//     autoCount: number,                         // times we performed this step
//     action: Descriptor & {eligible: boolean},  // last action chosen at this step
//     choice: Streak,                            // streak of that action
//     toggles: { [checkboxKey]: Streak & {label} },  // "keep me signed in" state ('on'/'off')
//     lastAutoAt: number,
//   } },
// }
// Streak = { key, count, updatedAt }: `count` consecutive choices of `key`.
(function (root) {
  'use strict';

  const load = (name) => (typeof module === 'object' ? require(`./${name}.js`) : root.DA[name]);
  const config = load('config');

  function emptySite() {
    return { paused: false, threshold: null, username: null, lastAuto: null, steps: {}, stats: { recorded: 0, auto: 0 } };
  }

  function bumpStat(site, name) {
    const stats = { recorded: 0, auto: 0, ...site.stats };
    stats[name] += 1;
    site.stats = stats;
  }

  /** Same key extends the streak; anything else starts a new streak of 1. */
  function recordChoice(streak, key, now) {
    const count = streak && streak.key === key ? streak.count + 1 : 1;
    return { key, count, updatedAt: now };
  }

  function demote(streak) {
    return streak ? { ...streak, count: 0 } : streak;
  }

  function isLearned(streak, threshold) {
    return Boolean(streak) && streak.count >= threshold;
  }

  function effectiveThreshold(site, settings) {
    return site.threshold || settings.threshold || config.DEFAULT_THRESHOLD;
  }

  function isWithin(at, now, windowMs) {
    return typeof at === 'number' && now - at < windowMs;
  }

  /** A user (not us) performed `action` at step `sig`. */
  function applyUserAction(site, { sig, description, title, path, action, isBack = false, toggles = [], username = null, now }) {
    const next = structuredClone(site);
    bumpStat(next, 'recorded');
    const previous = next.steps[sig] || { toggles: {}, lastAutoAt: 0, autoCount: 0 };
    const step = {
      ...previous,
      description,
      title,
      path,
      action,
      choice: recordChoice(previous.choice, action.key, now),
    };
    for (const toggle of toggles) {
      step.toggles[toggle.key] = { ...recordChoice(step.toggles[toggle.key], toggle.value, now), label: toggle.label };
    }
    next.steps[sig] = step;

    if (username) next.username = recordChoice(next.username, username, now);

    // Picking something else at the auto-performed step resets its streak via recordChoice.
    // Going "back" from the following screen demotes the auto-performed step.
    if (next.lastAuto && isWithin(next.lastAuto.at, now, config.DEMOTE_WINDOW_MS)) {
      const autoStep = next.steps[next.lastAuto.sig];
      if (autoStep && next.lastAuto.sig !== sig && isBack) autoStep.choice = demote(autoStep.choice);
    }
    next.lastAuto = null;
    return next;
  }

  /** We auto-performed the learned action at `sig`. Does not change the streak. */
  function applyAutoAction(site, sig, now) {
    const next = structuredClone(site);
    bumpStat(next, 'auto');
    const step = next.steps[sig];
    if (step) {
      step.lastAutoAt = now;
      step.autoCount = (step.autoCount || 0) + 1;
    }
    next.lastAuto = { sig, at: now };
    return next;
  }

  /** Browser back shortly after an auto action demotes that step. */
  function applyBackNavigation(site, now) {
    if (!site.lastAuto || !isWithin(site.lastAuto.at, now, config.DEMOTE_WINDOW_MS)) return site;
    const next = structuredClone(site);
    const step = next.steps[next.lastAuto.sig];
    if (step) step.choice = demote(step.choice);
    next.lastAuto = null;
    return next;
  }

  function forgetStep(site, sig) {
    const next = structuredClone(site);
    delete next.steps[sig];
    if (next.lastAuto && next.lastAuto.sig === sig) next.lastAuto = null;
    return next;
  }

  /** Learned, allowed by the guardrails, and not already auto-performed moments ago. */
  function canAutoRun(step, threshold, now) {
    return (
      Boolean(step && step.action && step.action.eligible) &&
      isLearned(step.choice, threshold) &&
      !isWithin(step.lastAutoAt, now, config.LOOP_WINDOW_MS)
    );
  }

  /** @returns {{key: string, checked: boolean}[]} */
  function learnedToggles(step, threshold) {
    return Object.entries((step && step.toggles) || {})
      .filter(([, streak]) => isLearned(streak, threshold))
      .map(([key, streak]) => ({ key, checked: streak.key === 'on' }));
  }

  function learnedUsername(site, threshold) {
    return isLearned(site.username, threshold) ? site.username.key : null;
  }

  const api = {
    emptySite,
    recordChoice,
    demote,
    isLearned,
    effectiveThreshold,
    applyUserAction,
    applyAutoAction,
    applyBackNavigation,
    forgetStep,
    canAutoRun,
    learnedToggles,
    learnedUsername,
  };

  if (typeof module === 'object') module.exports = api;
  else (root.DA = root.DA || {}).learning = api;
})(globalThis);
