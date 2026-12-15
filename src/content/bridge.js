(function () {
  'use strict';

  const pendingStatus = new Map();

  // Berichten van MAIN world -> chrome.storage / popup
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const data = e.data;
    if (!data || !data.__ptTasBridge || data.direction !== 'to-ext') return;

    if (data.action === 'storageSet' && data.key) {
      chrome.storage?.local?.set({ [data.key]: data.value });
    } else if (data.action === 'statusReply' && data.requestId) {
      const resolve = pendingStatus.get(data.requestId);
      if (resolve) {
        pendingStatus.delete(data.requestId);
        resolve(data.payload);
      }
    }
  });

  // Berichten van Extensie Popup -> MAIN world
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.__ptPopup) return;

    if (msg.action === 'getStatus') {
      const requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      const timer = setTimeout(() => {
        if (pendingStatus.has(requestId)) {
          pendingStatus.delete(requestId);
          sendResponse({ active: false });
        }
      }, 600);

      pendingStatus.set(requestId, (payload) => {
        clearTimeout(timer);
        sendResponse({ active: true, ...payload });
      });

      window.postMessage(
        { __ptTasBridge: true, direction: 'to-page', action: 'getStatus', requestId },
        '*'
      );
      return true; // async response
    }

    window.postMessage(
      { __ptTasBridge: true, direction: 'to-page', action: msg.action, value: msg.value },
      '*'
    );
    sendResponse({ ok: true });
    return false;
  });
})();
