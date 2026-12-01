// Options page: global toggles, blocklist, recorded data, export/import.
(function (root) {
  'use strict';

  const { recording, storage, ui } = root.DA;
  const { h } = ui;
  const $ = (id) => document.getElementById(id);

  async function loadSettings() {
    const settings = await storage.getSettings();
    $('enabled').checked = settings.enabled;
    $('helper').checked = settings.helper;
    $('autoConfirmPasskey').checked = settings.autoConfirmPasskey;
    $('blocklist').value = settings.blocklist.join('\n');
  }

  async function saveSettings() {
    const blocklist = $('blocklist')
      .value.split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    await storage.saveSettings({
      enabled: $('enabled').checked,
      helper: $('helper').checked,
      autoConfirmPasskey: $('autoConfirmPasskey').checked,
      blocklist,
    });
    $('saved').textContent = 'Saved';
    setTimeout(() => ($('saved').textContent = ''), 1500);
    await renderSites();
  }

  async function updateSite(origin, change) {
    await storage.updateSite(origin, change);
    await renderSites();
  }

  function siteSummary(site) {
    const parts = [`${Object.keys(site.steps).length} steps`, `${(site.stats && site.stats.auto) || 0} replayed clicks`];
    if (site.paused) parts.unshift('Paused');
    return parts.join(' · ');
  }

  function siteCard(origin, site) {
    const steps = ui.sortedSteps(site);
    return h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'site-head' },
        h('div', { class: 'body' }, h('div', { class: 'name' }, new URL(origin).host), h('div', { class: 'sub' }, siteSummary(site))),
        h('button', { class: 'btn danger', onclick: () => storage.deleteSite(origin).then(renderSites) }, 'Clear'),
      ),
      site.username && h('p', { class: 'group-label' }, 'Account'),
      site.username && ui.usernameRow(site.username, () => updateSite(origin, (s) => ({ ...s, username: null }))),
      steps.length > 0 && h('p', { class: 'group-label' }, 'Steps'),
      steps.map(([sig, step]) => ui.stepRow(step, () => updateSite(origin, (s) => recording.forgetStep(s, sig)))),
    );
  }

  async function renderSites() {
    const sites = (await storage.listSites()).filter(({ site }) => Object.keys(site.steps).length > 0 || site.username);
    const totalAuto = sites.reduce((sum, { site }) => sum + ((site.stats && site.stats.auto) || 0), 0);
    $('totals').textContent = sites.length ? `${sites.length} sites · ${totalAuto} replayed clicks` : '';
    const cards = sites.map(({ origin, site }) => siteCard(origin, site));
    $('sites').replaceChildren(...(cards.length ? cards : [h('section', { class: 'card' }, h('p', { class: 'empty' }, 'Nothing recorded yet.'))]));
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
    if (confirm('Forget the recordings for all sites?')) {
      await storage.clearAllSites();
      await renderSites();
    }
  });

  loadSettings();
  renderSites();
})(globalThis);
