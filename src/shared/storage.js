// chrome.storage.local access. Keys: "settings", "recording" and one "site:<origin>" per site.
(function (root) {
  'use strict';

  const load = (name) => (typeof module === 'object' ? require(`./${name}.js`) : root.DA[name]);
  const recording = load('recording');

  const SETTINGS_KEY = 'settings';
  const RECORDING_KEY = 'recording';
  const SITE_PREFIX = 'site:';

  // Storage is per browser profile on each machine, so this is a per-device default: on a Mac the
  // Dashlane prompt is followed by Touch ID, elsewhere confirming it would finish the login unattended.
  const isMac = typeof navigator === 'object' && /mac/i.test(navigator.platform || '');
  const DEFAULT_SETTINGS = Object.freeze({ enabled: true, helper: true, autoConfirmPasskey: isMac, blocklist: [] });

  const siteKey = (origin) => SITE_PREFIX + origin;
  const withSettingsDefaults = (value) => ({ ...DEFAULT_SETTINGS, ...(value || {}) });
  const withSiteDefaults = (value) => recording.upgradeSite(value);

  async function getSettings() {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    return withSettingsDefaults(stored[SETTINGS_KEY]);
  }

  async function saveSettings(settings) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  }

  async function getRecording() {
    const stored = await chrome.storage.local.get(RECORDING_KEY);
    return stored[RECORDING_KEY] || null;
  }

  function startRecording(tabId, now) {
    return chrome.storage.local.set({ [RECORDING_KEY]: { id: `${now}-${tabId}`, tabId, tabIds: [tabId], startedAt: now } });
  }

  function stopRecording() {
    return chrome.storage.local.remove(RECORDING_KEY);
  }

  async function getSite(origin) {
    const key = siteKey(origin);
    const stored = await chrome.storage.local.get(key);
    return withSiteDefaults(stored[key]);
  }

  function saveSite(origin, site) {
    return chrome.storage.local.set({ [siteKey(origin)]: site });
  }

  async function updateSite(origin, update) {
    const next = update(await getSite(origin));
    await saveSite(origin, next);
    return next;
  }

  function deleteSite(origin) {
    return chrome.storage.local.remove(siteKey(origin));
  }

  /** @returns {Promise<{origin: string, site: object}[]>} */
  async function listSites() {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all)
      .filter(([key]) => key.startsWith(SITE_PREFIX))
      .map(([key, value]) => ({ origin: key.slice(SITE_PREFIX.length), site: withSiteDefaults(value) }))
      .sort((a, b) => a.origin.localeCompare(b.origin));
  }

  async function clearAllSites() {
    const sites = await listSites();
    await chrome.storage.local.remove(sites.map(({ origin }) => siteKey(origin)));
  }

  function exportAll() {
    return chrome.storage.local.get(null);
  }

  /** Throws unless `data` looks like an export from this extension. */
  function validateImport(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object.');
    for (const [key, value] of Object.entries(data)) {
      if (key !== SETTINGS_KEY && key !== RECORDING_KEY && !key.startsWith(SITE_PREFIX)) throw new Error(`Unexpected key "${key}".`);
      if (!value || typeof value !== 'object') throw new Error(`Invalid value for "${key}".`);
    }
  }

  async function importAll(data) {
    validateImport(data);
    await chrome.storage.local.clear();
    await chrome.storage.local.set(data);
  }

  const api = {
    SETTINGS_KEY,
    RECORDING_KEY,
    DEFAULT_SETTINGS,
    siteKey,
    withSettingsDefaults,
    withSiteDefaults,
    getSettings,
    saveSettings,
    getRecording,
    startRecording,
    stopRecording,
    getSite,
    saveSite,
    updateSite,
    deleteSite,
    listSites,
    clearAllSites,
    exportAll,
    validateImport,
    importAll,
  };

  if (typeof module === 'object') module.exports = api;
  else (root.DA = root.DA || {}).storage = api;
})(globalThis);
