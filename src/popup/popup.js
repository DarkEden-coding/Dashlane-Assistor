// Popup: record a login, live view of the current page, and the recorded account and steps.
(function (root) {
  'use strict';

  const { config, rules, recording, storage, ui } = root.DA;
  const { h } = ui;
  const app = document.getElementById('app');

  const FIELD_NAMES = { identifier: 'Username', password: 'Password', otp: 'Code', remember: 'Remember me' };
  const BUTTON_TAGS = { recorded: 'recorded', blocked: 'never' };

  async function activeTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    try {
      return /^https?:$/.test(new URL(tab.url).protocol) ? tab : null;
    } catch {
      return null;
    }
  }

  /** Ask the tab's frames what they see. Null when no frame shows a login screen. */
  async function inspectTab(tabId) {
    try {
      return (await chrome.tabs.sendMessage(tabId, { type: 'da:inspect' })) || null;
    } catch {
      return null; // no login frame answered, or the page loaded before the extension
    }
  }

  function siteStatus(hostname, site, settings) {
    if (!settings.enabled) return { label: 'Off', kind: 'off' };
    if (rules.isBlocked(hostname, settings.blocklist)) return { label: 'Blocked', kind: 'off' };
    if (site.paused) return { label: 'Paused', kind: 'paused' };
    return { label: 'Active', kind: 'active' };
  }

  function timeAgo(at) {
    const seconds = Math.round((Date.now() - at) / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
    return `${Math.round(seconds / 3600)}h ago`;
  }

  function header(hostname, status, site, onChange) {
    const canPause = status.kind === 'active' || status.kind === 'paused';
    return h(
      'div',
      { class: 'header' },
      h('div', { class: 'logo' }, 'D'),
      h('div', { class: 'who' }, h('h1', {}, 'Dashlane Assistor'), h('div', { class: 'host', title: hostname }, hostname)),
      h('span', { class: `status ${status.kind}` }, status.label),
      canPause && h('button', { class: 'btn', onclick: () => onChange((s) => ({ ...s, paused: !s.paused })) }, site.paused ? 'Resume' : 'Pause'),
    );
  }

  function recordCard(tab, current, onRecord, onStop) {
    const now = Date.now();
    const here = recording.isRecordingTab(current, tab.id, now);
    const elsewhere = !here && Boolean(current) && now - current.startedAt < config.RECORDING_MAX_MS;
    let text = 'Click Record, then log in as usual. Later visits replay the same clicks.';
    if (here) text = 'Recording. Log in now, then press Stop.';
    if (elsewhere) text = 'Recording in another tab.';
    return h(
      'section',
      { class: `card record${here ? ' on' : ''}` },
      h('p', {}, text),
      here || elsewhere
        ? h('button', { class: 'btn danger', onclick: onStop }, 'Stop')
        : h('button', { class: 'btn primary', onclick: onRecord }, 'Record'),
    );
  }

  function pageCard(report) {
    if (!report) {
      return h('section', { class: 'card' }, h('h2', {}, 'This page'), h('p', { class: 'empty' }, 'No login screen detected.'));
    }
    const fieldChips = Object.entries(report.fields)
      .filter(([, state]) => state.count > 0)
      .map(([kind, state]) => h('span', { class: `chip ${state.filled === state.count ? 'filled' : 'unfilled'}` }, FIELD_NAMES[kind]));
    const buttonChips = report.buttons.map((button) =>
      h('span', { class: `chip ${button.status}`, title: button.label }, button.label, h('small', {}, BUTTON_TAGS[button.status])),
    );

    return h(
      'section',
      { class: 'card' },
      h('h2', {}, 'This page'),
      h('div', { class: 'page-title' }, report.title),
      h('div', { class: 'sub' }, report.isTop ? report.path : `${report.origin}${report.path}`, report.known ? ' · recorded' : ''),
      fieldChips.length > 0 && h('div', { class: 'chips' }, fieldChips),
      buttonChips.length > 0 && h('div', { class: 'chips' }, buttonChips),
      report.activity &&
        h('div', { class: 'activity' }, report.activity.text, ' ', h('time', {}, `· ${timeAgo(report.activity.at)}`)),
    );
  }

  function accountCard(site, onChange) {
    const content = site.username
      ? ui.usernameRow(site.username, () => onChange((s) => ({ ...s, username: null })))
      : h('p', { class: 'empty' }, 'None recorded.');
    return h('section', { class: 'card' }, h('h2', {}, 'Account'), content);
  }

  function stepsCard(site, onChange) {
    const entries = ui.sortedSteps(site);
    const replayed = (site.stats && site.stats.auto) || 0;
    const content = entries.length
      ? entries.map(([sig, step]) => ui.stepRow(step, () => onChange((s) => recording.forgetStep(s, sig))))
      : h('p', { class: 'empty' }, 'Nothing recorded on this site.');
    return h('section', { class: 'card' }, h('h2', {}, `Recorded steps${replayed ? ` · ${replayed} replayed` : ''}`), content);
  }

  async function helperStatus(settings) {
    if (!settings.helper) return { label: 'Helper off', kind: 'off' };
    let reply;
    try {
      reply = await chrome.runtime.sendNativeMessage('com.dashlane_assistor.helper', { action: 'ping' });
    } catch {
      return { label: 'Helper not installed', kind: 'off' };
    }
    if (reply.result === 'agent-not-running') return { label: 'Helper not running', kind: 'paused' };
    if (!reply.trusted) {
      // macOS asks for the Accessibility permission; on Linux the browser must be started with the flag.
      return /mac/i.test(navigator.platform)
        ? { label: 'Helper needs Accessibility', kind: 'paused' }
        : { label: 'Restart browser for accessibility', kind: 'paused', title: 'Quit the browser and start it from the app menu so it runs with --force-renderer-accessibility' };
    }
    return { label: 'Helper connected', kind: 'active' };
  }

  function footer(helper) {
    const openOptions = (event) => {
      event.preventDefault();
      chrome.runtime.openOptionsPage();
    };
    return h(
      'div',
      { class: 'footer' },
      h('span', { class: `status ${helper.kind}`, title: helper.title }, helper.label),
      h('a', { href: '#', onclick: openOptions }, 'Options'),
    );
  }

  async function render() {
    const tab = await activeTab();
    if (!tab) {
      app.replaceChildren(h('div', { class: 'header' }, h('div', { class: 'logo' }, 'D'), h('h1', {}, 'Dashlane Assistor')), h('p', { class: 'card empty' }, 'Not a web page.'));
      return;
    }
    const { origin, hostname } = new URL(tab.url);
    const [settings, site, current, report] = await Promise.all([
      storage.getSettings(),
      storage.getSite(origin),
      storage.getRecording(),
      inspectTab(tab.id),
    ]);
    const helper = await helperStatus(settings);
    const onChange = (change) => storage.updateSite(origin, change);
    const onRecord = () => storage.startRecording(tab.id, Date.now());
    const onStop = () => storage.stopRecording();

    app.replaceChildren(
      header(hostname, siteStatus(hostname, site, settings), site, onChange),
      recordCard(tab, current, onRecord, onStop),
      pageCard(report),
      accountCard(site, onChange),
      stepsCard(site, onChange),
      footer(helper),
    );
  }

  // Storage changes (recorded steps, start/stop, forget) redraw the popup.
  chrome.storage.onChanged.addListener((_changes, area) => {
    if (area === 'local') render();
  });
  render();
})(globalThis);
