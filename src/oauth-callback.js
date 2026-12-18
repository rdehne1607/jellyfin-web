const callback = new URL(window.location.href);
window.history.replaceState(null, '', callback.pathname);
const state = callback.searchParams.get('state');
if (state) {
    const channel = new BroadcastChannel('jellyfin-oauth-' + state);
    channel.postMessage(callback.href);
    channel.close();
    window.close();
}
