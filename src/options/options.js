// Options page: global toggle, threshold, blocklist, learned data, export/import.
(function (root) {
  'use strict';

  const { learning, storage, ui } = root.DA;
  const { h } = ui;
  const $ = (id) => document.getElementById(id);

  async function loadSettings() {
    const settings = await storage.getSettings();
    $('enabled').checked = settings.enabled;
    $('helper').checked = settings.helper;
    $('threshold').value = settings.threshold;
    $('blocklist').value = settings.blocklist.join('\n');
  }

  async function saveSettings() {
    const threshold = Math.max(1, Math.round(Number($('threshold').value)) || storage.DEFAULT_SETTINGS.threshold);
    const blocklist = $('blocklist')
      .value.split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    await storage.saveSettings({ enabled: $('enabled').checked, helper: $('helper').checked, threshold, blocklist });
    $('saved').textContent = 'Saved';
    setTimeout(() => ($('saved').textContent = ''), 1500);
    await renderSites();
  }

  function siteThresholdInput(origin, site, settings) {
    return h(
      'label',
      {},
      'Threshold',
      h('input', {
        type: 'number',
        class: 'num',
        min: '1',
        max: '20',
        placeholder: String(settings.threshold),
        title: 'Leave empty to use the global threshold',
        value: site.threshold || '',
        onchange: async (event) => {
          const value = Math.round(Number(event.target.value));
          await updateSite(origin, (s) => ({ ...s, threshold: value >= 1 ? value : null }));
        },
      }),
    );
  }

  async function updateSite(origin, change) {
    await storage.updateSite(origin, change);
    await renderSites();
  }

  function siteSummary(site, threshold) {
    const steps = Object.values(site.steps);
    const automated = steps.filter((step) => ui.stepStatus(step, threshold) === 'auto').length;
    const stats = site.stats || {};
    const parts = [`${automated}/${steps.length} steps auto`, `${stats.auto || 0} auto actions`, `${stats.recorded || 0} clicks recorded`];
    if (site.paused) parts.unshift('Paused');
    return parts.join(' · ');
  }

  function siteCard(origin, site, settings) {
    const threshold = learning.effectiveThreshold(site, settings);
    const steps = ui.sortedSteps(site);
    return h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'site-head' },
        h('div', { class: 'body' }, h('div', { class: 'name' }, new URL(origin).host), h('div', { class: 'sub' }, siteSummary(site, threshold))),
        siteThresholdInput(origin, site, settings),
        h('button', { class: 'btn danger', onclick: () => storage.deleteSite(origin).then(renderSites) }, 'Clear'),
      ),
      site.username && h('p', { class: 'group-label' }, 'Account'),
      site.username && ui.usernameRow(site.username, threshold, () => updateSite(origin, (s) => ({ ...s, username: null }))),
      steps.length > 0 && h('p', { class: 'group-label' }, 'Steps'),
      steps.map(([sig, step]) => ui.stepRow(step, threshold, () => updateSite(origin, (s) => learning.forgetStep(s, sig)))),
    );
  }

  async function renderSites() {
    const [settings, sites] = await Promise.all([storage.getSettings(), storage.listSites()]);
    const totalAuto = sites.reduce((sum, { site }) => sum + ((site.stats && site.stats.auto) || 0), 0);
    $('totals').textContent = sites.length ? `${sites.length} sites · ${totalAuto} auto actions` : '';
    const cards = sites.map(({ origin, site }) => siteCard(origin, site, settings));
    $('sites').replaceChildren(...(cards.length ? cards : [h('section', { class: 'card' }, h('p', { class: 'empty' }, 'Nothing learned yet.'))]));
  }

  async function exportJson() {
    const data = await storage.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    h('a', { href: url, download: `dashlane-assistor-${new Date().toISOString().slice(0, 10)}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importJson(event) {
    const [file] = event.target.files;
    if (!file) return;
    $('import-error').textContent = '';
    try {
      await storage.importAll(JSON.parse(await file.text()));
      await loadSettings();
      await renderSites();
    } catch (error) {
      $('import-error').textContent = `Import failed: ${error.message}`;
    } finally {
      event.target.value = '';
    }
  }

  $('save').addEventListener('click', saveSettings);
  $('export').addEventListener('click', exportJson);
  $('import').addEventListener('change', importJson);
  $('clear-all').addEventListener('click', async () => {
    if (confirm('Forget everything learned on all sites?')) {
      await storage.clearAllSites();
      await renderSites();
    }
  });

  loadSettings();
  renderSites();
})(globalThis);
