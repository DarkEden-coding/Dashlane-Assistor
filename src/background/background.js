// Relays content-script requests to the companion app over native messaging, tells content
// scripts which tab they are in (for recording), and badges the tab being recorded.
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

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[RECORDING_KEY]) return;
  const { oldValue, newValue } = changes[RECORDING_KEY];
  if (oldValue) chrome.action.setBadgeText({ tabId: oldValue.tabId, text: '' }).catch(() => {});
  if (newValue) {
    chrome.action.setBadgeBackgroundColor({ tabId: newValue.tabId, color: '#d93025' }).catch(() => {});
    chrome.action.setBadgeText({ tabId: newValue.tabId, text: 'REC' }).catch(() => {});
  }
});
