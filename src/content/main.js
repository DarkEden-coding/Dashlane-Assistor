// Content script entry point. While the user records a login in this tab it stores what they
// click on each login screen; afterwards it replays the recorded click on each screen.
(function (root) {
  'use strict';

  if (!/^https?:$/.test(location.protocol)) return;

  const { config, rules, actions, signature, recording, storage, dom } = root.DA;
  const origin = location.origin;
  const siteKey = storage.siteKey(origin);

  // In-memory copies, kept fresh via storage.onChanged. Writes go straight from these
  // copies so a click that navigates away still gets recorded.
  let settings = storage.withSettingsDefaults();
  let site = recording.emptySite();
  let activeRecording = null; // the extension-wide recording session, if any
  let tabId = null;
  let loaded = false;

  let handledSig = null; // screen already evaluated for automation
  let evaluating = false;
  let evaluateAgain = false;
  let debounceTimer = null;
  let performingAuto = false; // true while we dispatch our own clicks
  let lastRecorded = null; // {sig, key, at} for click+submit de-duplication
  const typedInputs = new WeakSet(); // inputs the user typed into
  let activity = null; // {text, at}: latest thing automation did or is waiting on, for the popup
  let passkeyPending = false; // a confirmPasskey request is in flight
  let lastWatchAt = 0; // last time the helper was told a passkey prompt may come

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isEnabledHere = () => settings.enabled && !rules.isBlocked(location.hostname, settings.blocklist);
  const isRecording = () => recording.isRecordingTab(activeRecording, tabId, Date.now());

  function setActivity(text) {
    activity = { text, at: Date.now() };
  }

  function commit(nextSite) {
    site = nextSite;
    storage.saveSite(origin, nextSite).catch(() => {});
  }

  function performAuto(click) {
    performingAuto = true;
    try {
      click();
    } finally {
      performingAuto = false;
    }
  }

  /** Poll until `check` returns a truthy value or the timeout passes. */
  async function waitFor(check, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const result = check();
      if (result) return result;
      if (Date.now() >= deadline) return null;
      await sleep(config.POLL_MS);
    }
  }

  function readStep() {
    const snapshot = dom.takeSnapshot(document);
    if (!snapshot.loginLike) return null;
    return {
      snapshot,
      sig: signature.buildSignature(snapshot.plain),
      description: signature.describeStep(snapshot.plain),
      title: signature.stepTitle(snapshot.plain),
      path: signature.normalizePath(snapshot.plain.path),
    };
  }

  // ---- Companion app ----------------------------------------------------------

  const HELPER_MESSAGES = {
    'picked-account': 'Helper picked your account in Dashlane',
    'confirmed-passkey': 'Helper confirmed the Dashlane passkey dialog',
    'agent-not-running': 'Helper app is not running',
    'host-not-installed': 'Helper app is not installed',
    'not-trusted': 'Helper cannot read the browser through Accessibility',
    'page-not-in-front': 'Helper skipped: the browser window is not in front',
    'no-dropdown': 'Helper skipped: Dashlane did not open its list',
    'account-not-listed': 'Helper skipped: your account is not in Dashlane\'s list',
    'no-dialog': 'Helper: no Dashlane passkey dialog appeared',
  };

  /** Ask the companion app (via the background worker) to act. Resolves to its reply or null. */
  async function askHelper(request, { quiet = false } = {}) {
    if (!settings.helper) return null;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'da:helper', request });
      if (reply && !quiet) setActivity(HELPER_MESSAGES[reply.result] || `Helper: ${reply.result}`);
      return reply;
    } catch {
      return null;
    }
  }

  /** Have the helper open Dashlane's list on the password field and pick the recorded account right away. */
  async function fillPasswordWithHelper(input) {
    const username = site.username;
    if (!input || !username || !settings.helper) return;
    if (input.value || typedInputs.has(input) || site.paused) return;
    await askHelper({ action: 'fill', username, fieldId: input.id });
  }

  /**
   * Let the helper press Continue in Dashlane's passkey prompt, so the login goes straight on to the
   * system prompt (Touch ID). This runs on every site, recorded or not, paused or not; only the
   * setting turns it off. It starts on for macOS, where that second prompt still needs the user.
   */
  async function confirmPasskey() {
    if (!loaded || passkeyPending || !settings.autoConfirmPasskey) return;
    passkeyPending = true;
    try {
      await askHelper({ action: 'confirmPasskey', username: site.username });
    } finally {
      passkeyPending = false;
    }
  }

  /** Tell the helper a passkey prompt may appear soon, so it searches harder for a while. Cheap and silent. */
  function watchForPasskey() {
    const now = Date.now();
    if (!settings.autoConfirmPasskey || now - lastWatchAt < config.PASSKEY_WATCH_THROTTLE_MS) return;
    lastWatchAt = now;
    askHelper({ action: 'watchPasskey' }, { quiet: true });
  }

  /** Dashlane draws its prompts in a chrome-extension:// frame added to the page. */
  function isDashlaneUi(element) {
    if (/dashlane/i.test(`${element.tagName} ${element.id}`)) return true;
    const frames = element.tagName === 'IFRAME' ? [element] : element.querySelectorAll ? element.querySelectorAll('iframe') : [];
    return [...frames].some((frame) => /^chrome-extension:/.test(frame.src || ''));
  }

  function noticeDashlaneUi(records) {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element && isDashlaneUi(node)) return watchForPasskey();
      }
    }
  }

  /** The page-world hook (webauthn.js) reports passkey requests, which is when Dashlane shows its prompt. */
  function onPageMessage(event) {
    if (event.source !== window || !event.data || event.data.source !== 'dashlane-assistor') return;
    if (event.data.type === 'webauthn') confirmPasskey();
  }

  // ---- Recording user actions -------------------------------------------------

  /** `fromSubmit`: a form submit, which follows the click that caused it (if any) on the same screen. */
  function recordUserAction(element, { fromSubmit = false } = {}) {
    if (!loaded || performingAuto || !isEnabledHere() || !isRecording()) return;
    const step = readStep();
    if (!step) return;

    const { snapshot } = step;
    const descriptor = element ? dom.describe(element) : actions.makeDescriptor({ role: 'submit', label: 'submit form' });
    // Back-style and dangerous clicks are never replayed, so they don't overwrite the screen's recorded action.
    if (!rules.isReplayable(descriptor.label)) return;
    const now = Date.now();
    // A submit right after a click on this screen is that click's doing (often a script calling
    // form.requestSubmit(), whose guessed default button is not what the user pressed).
    const recentSameScreen = lastRecorded && lastRecorded.sig === step.sig && now - lastRecorded.at < config.DUPLICATE_RECORD_MS;
    if (recentSameScreen && (fromSubmit || lastRecorded.key === descriptor.key)) return;
    lastRecorded = { sig: step.sig, key: descriptor.key, at: now };

    const identifierValue = snapshot.inputs.identifier.map((input) => input.value.trim()).find(Boolean);
    const username = identifierValue && identifierValue.length <= config.MAX_USERNAME_LENGTH ? identifierValue : null;
    const toggles = snapshot.inputs.remember.map((checkbox) => {
      const { key, label } = dom.describe(checkbox);
      return { key, label, checked: checkbox.checked };
    });

    commit(
      recording.recordAction(site, {
        recordingId: activeRecording.id,
        sig: step.sig,
        description: step.description,
        title: step.title,
        path: step.path,
        action: descriptor,
        toggles,
        username,
        now,
      }),
    );
    setActivity(`Recorded "${descriptor.label || descriptor.anchor}"`);
  }

  function onClick(event) {
    if (!event.isTrusted) return;
    const element = dom.clickableFromEvent(event);
    if (!element) return;
    recordUserAction(element);
    if (rules.isPasskeyAction(dom.describe(element).label)) confirmPasskey();
  }

  function onSubmit(event) {
    if (!event.isTrusted) return;
    const form = event.target;
    recordUserAction(event.submitter || dom.defaultSubmitButton(form), { fromSubmit: true });
  }

  function onInput(event) {
    if (event.isTrusted) typedInputs.add(event.composedPath()[0]);
  }

  // ---- Automation -------------------------------------------------------------

  function scheduleEvaluate() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(evaluate, config.EVALUATE_DEBOUNCE_MS);
  }

  async function evaluate() {
    if (evaluating) {
      evaluateAgain = true;
      return;
    }
    evaluating = true;
    try {
      await runAutomation();
    } catch (error) {
      console.debug('[Dashlane Assistor]', error);
    } finally {
      evaluating = false;
      if (evaluateAgain) {
        evaluateAgain = false;
        scheduleEvaluate();
      }
    }
  }

  async function runAutomation() {
    if (!loaded || !isEnabledHere() || site.paused || isRecording()) return;
    const step = readStep();
    if (!step) {
      handledSig = null;
      return;
    }
    if (step.sig === handledSig) return;
    handledSig = step.sig;
    watchForPasskey(); // a login screen may ask for a passkey without any click

    await Promise.all([fillRecordedUsername(step.snapshot.inputs.identifier[0]), fillPasswordWithHelper(step.snapshot.inputs.password[0])]);
    const recordedSig = recording.findStepSig(site, step.sig);
    if (!recordedSig) return setActivity(`Nothing recorded for "${step.title}"`);
    await replayClick(step.sig, recordedSig);
  }

  async function fillRecordedUsername(input) {
    const username = site.username;
    if (!input || !username) return;

    await sleep(config.USERNAME_WAIT_MS); // give Dashlane the first chance
    if (!input.isConnected || typedInputs.has(input) || input.value === username) return;
    dom.setInputValue(input, username);
    setActivity(`Typed recorded username ${username}`);
    guardUsername(input, username);
  }

  /** Re-apply the username if a script (e.g. a late Dashlane fill) replaces it shortly after. */
  function guardUsername(input, username) {
    const onFieldInput = (event) => {
      if (event.isTrusted) return stop();
      if (input.value !== username) dom.setInputValue(input, username);
    };
    const stop = () => input.removeEventListener('input', onFieldInput);
    input.addEventListener('input', onFieldInput);
    setTimeout(stop, config.USERNAME_GUARD_MS);
  }

  /** 'ready' when all visible login fields are filled by autofill, 'abort' if the user is typing. */
  function loginFieldsState() {
    const inputs = dom.findLoginInputs(document);
    const required = [...inputs.identifier, ...inputs.password, ...inputs.otp];
    if (required.some((input) => typedInputs.has(input))) return 'abort';
    const filled = required.every((input) => input.value.trim() !== '');
    const otpComplete = inputs.otp.every((input) => input.value.trim().length >= 6);
    return filled && otpComplete ? 'ready' : null;
  }

  function findTarget(stored) {
    const match = actions.findMatch(stored, dom.takeSnapshot(document).clickables);
    return match ? match.element : null;
  }

  function applyRecordedToggles(stepData, snapshot) {
    for (const { key, checked } of recording.recordedToggles(stepData)) {
      const checkbox = snapshot.inputs.remember.find((input) => dom.describe(input).key === key);
      if (checkbox && checkbox.checked !== checked) performAuto(() => checkbox.click());
    }
  }

  /** Replay screen `sig` using the step recorded as `recordedSig` (the same screen, maybe under another URL path). */
  async function replayClick(sig, recordedSig) {
    const stepData = site.steps[recordedSig];
    if (!recording.canReplay(stepData, Date.now())) return setActivity(`Skipped "${stepData.title}": replayed moments ago`);

    const label = stepData.action.label || stepData.action.anchor;
    setActivity(`Looking for "${label}"`);
    const target = await waitFor(() => findTarget(stepData.action), config.TARGET_WAIT_MS);
    if (!target) return setActivity(`Skipped: "${label}" not found on the page`);
    setActivity('Waiting for Dashlane to fill the fields');
    const fields = await waitFor(loginFieldsState, config.FIELD_FILL_TIMEOUT_MS);
    if (fields === 'abort') return setActivity('Skipped: you started typing');
    if (fields !== 'ready') return setActivity('Skipped: fields were not filled in time');

    // Re-check everything against the live page right before clicking.
    const current = readStep();
    if (!current || current.sig !== sig || !target.isConnected) return;
    if (site.paused || !isEnabledHere() || isRecording()) return;
    if (!rules.isReplayable(dom.describe(target).label)) return setActivity(`Skipped: "${label}" failed the safety check`);
    if (!recording.canReplay(site.steps[recordedSig], Date.now())) return;

    applyRecordedToggles(stepData, current.snapshot);
    commit(recording.applyAutoAction(site, recordedSig, Date.now()));
    performAuto(() => target.click());
    setActivity(`Clicked "${label}"`);
    if (rules.isPasskeyAction(stepData.action.label)) confirmPasskey();
  }

  // ---- Popup inspection -------------------------------------------------------

  function filledState(inputs) {
    return { count: inputs.length, filled: inputs.filter((input) => input.value.trim() !== '').length };
  }

  /** Classify a visible button for the popup: the recorded one, and ones that can never be replayed. */
  function buttonStatus(descriptor, recordedMatch) {
    if (descriptor === recordedMatch) return 'recorded';
    if (rules.isDangerous(descriptor.label)) return 'blocked';
    return null;
  }

  /** What this frame sees right now. Null when it shows no login screen. */
  function inspect() {
    const step = readStep();
    if (!step) return null;
    const { snapshot } = step;
    const recordedSig = recording.findStepSig(site, step.sig);
    const stepData = recordedSig ? site.steps[recordedSig] : null;
    const recordedMatch = stepData ? actions.findMatch(stepData.action, snapshot.clickables) : null;
    const buttons = snapshot.clickables
      .map((descriptor) => ({ label: descriptor.label, status: buttonStatus(descriptor, recordedMatch) }))
      .filter((button) => button.status && button.label)
      .slice(0, 12);

    return {
      origin,
      isTop: window === window.top,
      title: step.title,
      path: step.path,
      known: Boolean(stepData),
      fields: {
        identifier: filledState(snapshot.inputs.identifier),
        password: filledState(snapshot.inputs.password),
        otp: filledState(snapshot.inputs.otp),
        remember: { count: snapshot.inputs.remember.length, filled: snapshot.inputs.remember.filter((box) => box.checked).length },
      },
      buttons,
      activity,
    };
  }

  // ---- Startup ----------------------------------------------------------------

  document.addEventListener('click', onClick, true);
  document.addEventListener('submit', onSubmit, true);
  document.addEventListener('input', onInput, true);
  window.addEventListener('message', onPageMessage);

  // The popup asks every frame; only a frame showing a login screen answers.
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'da:inspect' || !loaded) return false;
    const report = inspect();
    if (report) sendResponse(report);
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[storage.SETTINGS_KEY]) settings = storage.withSettingsDefaults(changes[storage.SETTINGS_KEY].newValue);
    if (changes[siteKey]) site = storage.withSiteDefaults(changes[siteKey].newValue);
    if (changes[storage.RECORDING_KEY]) {
      activeRecording = changes[storage.RECORDING_KEY].newValue || null;
      handledSig = null; // replay the current screen once recording stops
      scheduleEvaluate();
    }
  });

  const getTabId = () => chrome.runtime.sendMessage({ type: 'da:tab-id' }).catch(() => null);

  Promise.all([storage.getSettings(), storage.getSite(origin), storage.getRecording(), getTabId()]).then(([storedSettings, storedSite, storedRecording, ownTabId]) => {
    settings = storedSettings;
    site = storedSite;
    activeRecording = storedRecording;
    tabId = ownTabId;
    loaded = true;

    // `document`, not documentElement: at document_start the <html> element may not exist yet.
    new MutationObserver((records) => {
      scheduleEvaluate();
      noticeDashlaneUi(records);
    }).observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
    });
    window.addEventListener('pageshow', scheduleEvaluate);
    scheduleEvaluate();
  });
})(globalThis);
