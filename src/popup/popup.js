// Popup: live view of the current page, site stats, learned account and steps.
(function (root) {
  'use strict';

  const { rules, learning, storage, ui } = root.DA;
  const { h } = ui;
  const app = document.getElementById('app');

  const FIELD_NAMES = { identifier: 'Username', password: 'Password', otp: 'Code', remember: 'Remember me' };
  const BUTTON_TAGS = { learned: 'auto', allowed: 'can learn', blocked: 'never' };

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

  function statTiles(site, threshold) {
    const steps = Object.values(site.steps);
    const automated = steps.filter((step) => step.action.eligible && learning.isLearned(step.choice, threshold)).length;
    const stats = site.stats || {};
    const tile = (value, label) => h('div', { class: 'stat' }, h('b', {}, value), h('span', {}, label));
    return h(
      'div',
      { class: 'stats' },
      tile(stats.auto || 0, 'Auto actions'),
      tile(`${automated}/${steps.length}`, 'Steps automated'),
      tile(stats.recorded || 0, 'Clicks recorded'),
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
      h('div', { class: 'sub' }, report.isTop ? report.path : `${report.origin}${report.path}`, report.known ? '' : ' · new step'),
      fieldChips.length > 0 && h('div', { class: 'chips' }, fieldChips),
      buttonChips.length > 0 && h('div', { class: 'chips' }, buttonChips),
      report.activity &&
        h('div', { class: 'activity' }, report.activity.text, ' ', h('time', {}, `· ${timeAgo(report.activity.at)}`)),
    );
  }

  function accountCard(site, threshold, onChange) {
    const content = site.username
      ? ui.usernameRow(site.username, threshold, () => onChange((s) => ({ ...s, username: null })))
      : h('p', { class: 'empty' }, 'Not learned yet.');
    return h('section', { class: 'card' }, h('h2', {}, 'Account'), content);
  }

  function stepsCard(site, threshold, onChange) {
    const entries = ui.sortedSteps(site);
    const content = entries.length
      ? entries.map(([sig, step]) => ui.stepRow(step, threshold, () => onChange((s) => learning.forgetStep(s, sig))))
      : h('p', { class: 'empty' }, 'None yet. Log in a few times to teach it.');
    return h('section', { class: 'card' }, h('h2', {}, 'Learned steps'), content);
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
    if (!reply.trusted) return { label: 'Helper needs Accessibility', kind: 'paused' };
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
      h('span', { class: `status ${helper.kind}` }, helper.label),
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
    const [settings, site, report] = await Promise.all([storage.getSettings(), storage.getSite(origin), inspectTab(tab.id)]);
    const threshold = learning.effectiveThreshold(site, settings);
    const helper = await helperStatus(settings);
    const onChange = async (change) => {
      await storage.updateSite(origin, change);
      await render();
    };

    app.replaceChildren(
      header(hostname, siteStatus(hostname, site, settings), site, onChange),
      statTiles(site, threshold),
      pageCard(report),
      accountCard(site, threshold, onChange),
      stepsCard(site, threshold, onChange),
      footer(helper),
    );
  }

  render();
})(globalThis);
