// Content script entry point. Records what the user does on login screens and, once
// a step is learned, performs the same action automatically.
(function (root) {
  'use strict';

  if (!/^https?:$/.test(location.protocol)) return;

  const { config, rules, actions, signature, learning, storage, dom } = root.DA;
  const origin = location.origin;
  const siteKey = storage.siteKey(origin);

  // In-memory copies, kept fresh via storage.onChanged. Writes go straight from these
  // copies so a click that navigates away still gets recorded.
  let settings = storage.withSettingsDefaults();
  let site = learning.emptySite();
  let loaded = false;

  let handledSig = null; // screen already evaluated for automation
  let evaluating = false;
  let evaluateAgain = false;
  let debounceTimer = null;
  let performingAuto = false; // true while we dispatch our own clicks
  let lastRecorded = null; // {sig, key, at} for click+submit de-duplication
  const typedInputs = new WeakSet(); // inputs the user typed into
  let activity = null; // {text, at}: latest thing automation did or is waiting on, for the popup

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isEnabledHere = () => settings.enabled && !rules.isBlocked(location.hostname, settings.blocklist);
  const threshold = () => learning.effectiveThreshold(site, settings);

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
    'not-trusted': 'Helper needs Accessibility permission',
    'page-not-in-front': 'Helper skipped: the browser window is not in front',
    'no-dropdown': 'Helper skipped: Dashlane did not open its list',
    'account-not-listed': 'Helper skipped: your account is not in Dashlane\'s list',
    'no-dialog': 'Helper: no Dashlane passkey dialog appeared',
  };

  /** Ask the companion app (via the background worker) to act. Resolves to its reply or null. */
  async function askHelper(request) {
    if (!settings.helper) return null;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'da:helper', request });
      if (reply) setActivity(HELPER_MESSAGES[reply.result] || `Helper: ${reply.result}`);
      return reply;
    } catch {
      return null;
    }
  }

  /** If Dashlane hasn't filled the password shortly after the step appears, have the helper pick the learned account. */
  async function fillPasswordWithHelper(input) {
    const username = learning.learnedUsername(site, threshold());
    if (!input || !username || !settings.helper) return;
    await sleep(config.HELPER_FILL_DELAY_MS);
    if (!input.isConnected || input.value || typedInputs.has(input) || site.paused) return;
    await askHelper({ action: 'fill', username, fieldId: input.id });
  }

  /** After a passkey button is pressed, let the helper confirm Dashlane's dialog for the learned account. */
  function confirmPasskeyAfter(descriptor) {
    if (site.paused || !isEnabledHere() || !rules.isPasskeyAction(descriptor.label)) return;
    askHelper({ action: 'confirmPasskey', username: learning.learnedUsername(site, threshold()) });
  }

  // ---- Recording user actions -------------------------------------------------

  function recordUserAction(element) {
    if (!loaded || performingAuto || !isEnabledHere()) return;
    const step = readStep();
    if (!step) return;

    const { snapshot } = step;
    const descriptor = element ? dom.describe(element) : actions.makeDescriptor({ role: 'submit', label: 'submit form' });
    const now = Date.now();
    if (lastRecorded && lastRecorded.sig === step.sig && lastRecorded.key === descriptor.key && now - lastRecorded.at < config.DUPLICATE_RECORD_MS) {
      return;
    }
    lastRecorded = { sig: step.sig, key: descriptor.key, at: now };

    const eligible = rules.isAutoClickable(descriptor, snapshot.plain.heading);
    const identifierValue = snapshot.inputs.identifier.map((input) => input.value.trim()).find(Boolean);
    const username = eligible && identifierValue && identifierValue.length <= config.MAX_USERNAME_LENGTH ? identifierValue : null;
    const toggles = snapshot.inputs.remember.map((checkbox) => {
      const { key, label } = dom.describe(checkbox);
      return { key, label, value: checkbox.checked ? 'on' : 'off' };
    });

    commit(
      learning.applyUserAction(site, {
        sig: step.sig,
        description: step.description,
        title: step.title,
        path: step.path,
        action: { ...descriptor, eligible },
        isBack: rules.isBackAction(descriptor.label),
        toggles,
        username,
        now,
      }),
    );
  }

  function onClick(event) {
    if (!event.isTrusted) return;
    const element = dom.clickableFromEvent(event);
    if (!element) return;
    recordUserAction(element);
    if (loaded) confirmPasskeyAfter(dom.describe(element));
  }

  function onSubmit(event) {
    if (!event.isTrusted) return;
    const form = event.target;
    recordUserAction(event.submitter || dom.defaultSubmitButton(form));
  }

  function onInput(event) {
    if (event.isTrusted) typedInputs.add(event.composedPath()[0]);
  }

  function onBackNavigation() {
    if (loaded && isEnabledHere()) commit(learning.applyBackNavigation(site, Date.now()));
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
    if (!loaded || !isEnabledHere() || site.paused) return;
    const step = readStep();
    if (!step) {
      handledSig = null;
      return;
    }
    if (step.sig === handledSig) return;
    handledSig = step.sig;

    await fillLearnedUsername(step.snapshot.inputs.identifier[0]);
    await fillPasswordWithHelper(step.snapshot.inputs.password[0]);
    await autoClick(step.sig);
  }

  async function fillLearnedUsername(input) {
    const username = learning.learnedUsername(site, threshold());
    if (!input || !username) return;

    await sleep(config.USERNAME_WAIT_MS); // give Dashlane the first chance
    if (!input.isConnected || typedInputs.has(input) || input.value === username) return;
    dom.setInputValue(input, username);
    setActivity(`Typed learned username ${username}`);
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

  function applyLearnedToggles(stepData, snapshot) {
    for (const { key, checked } of learning.learnedToggles(stepData, threshold())) {
      const checkbox = snapshot.inputs.remember.find((input) => dom.describe(input).key === key);
      if (checkbox && checkbox.checked !== checked) performAuto(() => checkbox.click());
    }
  }

  async function autoClick(sig) {
    const stepData = site.steps[sig];
    if (!learning.canAutoRun(stepData, threshold(), Date.now())) return;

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
    if (site.paused || !isEnabledHere()) return;
    if (!rules.isAutoClickable(dom.describe(target), current.snapshot.plain.heading)) return setActivity(`Skipped: "${label}" failed the safety check`);
    if (!learning.canAutoRun(site.steps[sig], threshold(), Date.now())) return;

    applyLearnedToggles(stepData, current.snapshot);
    commit(learning.applyAutoAction(site, sig, Date.now()));
    performAuto(() => target.click());
    setActivity(`Clicked "${label}"`);
    confirmPasskeyAfter(stepData.action);
  }

  // ---- Popup inspection -------------------------------------------------------

  function filledState(inputs) {
    return { count: inputs.length, filled: inputs.filter((input) => input.value.trim() !== '').length };
  }

  /** Classify a visible button for the popup. Only buttons the rules care about are listed. */
  function buttonStatus(descriptor, heading, learnedMatch) {
    if (descriptor === learnedMatch) return 'learned';
    if (rules.isDangerous(descriptor.label)) return 'blocked';
    if (rules.isAutoClickable(descriptor, heading)) return 'allowed';
    return null;
  }

  /** What this frame sees right now. Null when it shows no login screen. */
  function inspect() {
    const step = readStep();
    if (!step) return null;
    const { snapshot } = step;
    const stepData = site.steps[step.sig];
    const learnedMatch = stepData ? actions.findMatch(stepData.action, snapshot.clickables) : null;
    const buttons = snapshot.clickables
      .map((descriptor) => ({ label: descriptor.label, status: buttonStatus(descriptor, snapshot.plain.heading, learnedMatch) }))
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
  window.addEventListener('popstate', onBackNavigation);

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
  });

  Promise.all([storage.getSettings(), storage.getSite(origin)]).then(([storedSettings, storedSite]) => {
    settings = storedSettings;
    site = storedSite;
    loaded = true;

    const navigation = performance.getEntriesByType('navigation')[0];
    if (navigation && navigation.type === 'back_forward') onBackNavigation();

    new MutationObserver(scheduleEvaluate).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
    });
    window.addEventListener('pageshow', scheduleEvaluate);
    scheduleEvaluate();
  });
})(globalThis);
