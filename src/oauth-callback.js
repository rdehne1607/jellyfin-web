const callback = new URL(window.location.href);
window.history.replaceState(null, '', callback.pathname);
const state = callback.searchParams.get('state');
const key = 'jellyfin.oidc.pending';
const pending = JSON.parse(sessionStorage.getItem(key) || 'null');
if (state && pending?.state === state && !pending.callback && pending.expires > Date.now()
    && new URL(pending.returnTo).origin === window.location.origin) {
    pending.callback = callback.href;
    sessionStorage.setItem(key, JSON.stringify(pending));
    window.location.replace(pending.returnTo);
} else if (state) {
    const channel = new BroadcastChannel('jellyfin-oauth-' + state);
    channel.postMessage(callback.href);
    channel.close();
    window.close();
}
