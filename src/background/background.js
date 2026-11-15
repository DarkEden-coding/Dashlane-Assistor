// Relays content-script requests to the companion app over native messaging.
// The request's origin comes from the sender, so a page can't point the helper at another site.
const HELPER_HOST = 'com.dashlane_assistor.helper';

function askHelper(request) {
  return chrome.runtime
    .sendNativeMessage(HELPER_HOST, request)
    .catch(() => ({ ok: false, result: 'host-not-installed', trusted: false }));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'da:helper' || !sender.origin) return false;
  askHelper({ ...message.request, origin: sender.origin }).then(sendResponse);
  return true; // async response
});
