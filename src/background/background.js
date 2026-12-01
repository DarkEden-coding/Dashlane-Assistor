// Relays content-script requests to the companion app over native messaging, tells content
// scripts which tab they are in (for recording), adds sign-in popups to the recording, and
// badges the tabs being recorded.
// The helper request's origin comes from the sender, so a page can't point the helper at another site.
const HELPER_HOST = 'com.dashlane_assistor.helper';
const RECORDING_KEY = 'recording';

function askHelper(request) {
  return chrome.runtime
    .sendNativeMessage(HELPER_HOST, request)
    .catch(() => ({ ok: false, result: 'host-not-installed', trusted: false }));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;
  if (message.type === 'da:tab-id') {
    sendResponse(sender.tab ? sender.tab.id : null);
    return false;
  }
  if (message.type !== 'da:helper' || !sender.origin) return false;
  askHelper({ ...message.request, origin: sender.origin }).then(sendResponse);
  return true; // async response
});

const recordingTabIds = (session) => (session ? session.tabIds || [session.tabId] : []);

async function getRecording() {
  const stored = await chrome.storage.local.get(RECORDING_KEY);
  return stored[RECORDING_KEY] || null;
}

function showRecordingBadge(tabId) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#d93025' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: 'REC' }).catch(() => {});
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[RECORDING_KEY]) return;
  const { oldValue, newValue } = changes[RECORDING_KEY];
  for (const tabId of recordingTabIds(oldValue)) chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  for (const tabId of recordingTabIds(newValue)) showRecordingBadge(tabId);
});

// Chrome drops a tab's badge when it navigates, so put it back on every redirect.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') return;
  if (recordingTabIds(await getRecording()).includes(tabId)) showRecordingBadge(tabId);
});

// "Sign in with ..." buttons often open the identity provider in a popup; record that too.
chrome.tabs.onCreated.addListener(async (tab) => {
  const session = await getRecording();
  if (tab.openerTabId === undefined || !session) return;
  const tabIds = recordingTabIds(session);
  if (!tabIds.includes(tab.openerTabId) || tabIds.includes(tab.id)) return;
  await chrome.storage.local.set({ [RECORDING_KEY]: { ...session, tabIds: [...tabIds, tab.id] } });
});
