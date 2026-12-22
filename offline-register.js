if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/offline-sw.js', { type: 'module', scope: '/', updateViaCache: 'none' }).catch(() => {
    // Downloads page explains unavailable storage/worker support without blocking streaming.
  });
}
