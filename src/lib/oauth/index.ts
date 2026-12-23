/* eslint-disable @typescript-eslint/naming-convention -- OAuth protocol field names use snake_case. */
/* eslint-disable compat/compat -- The login controller checks oauthSupported before use. */
import type { Api } from '@jellyfin/sdk';
import type { AuthenticationResult } from '@jellyfin/sdk/lib/generated-client/models/authentication-result';

interface Grant {
    resource: string
    issuer: string
    platform: string
    clientId: string
    scope: string
    tokenUrl: string
    authorizeUrl: string
    requireIssuer: boolean
    automatic: boolean
}

interface TokenResponse {
    error?: string
    access_token?: string
    token_type?: string
    id_token?: string
}

// Keep older WebViews on the existing login screen when the required APIs are absent.
export function oauthSupported() {
    if (!window.isSecureContext || !('AbortController' in window) || !('fetch' in window)) return false;
    const native = window.NativeShell?.oauth;
    return native?.platform === 'desktoptv' || (Boolean(window.crypto?.subtle) && (Boolean(native) || 'BroadcastChannel' in window));
}

const invalid = () => new Error('OAuth sign-in failed');

function https(value: string, identifier = false) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || (identifier && url.search)) {
        throw invalid();
    }
    return url;
}

function request(url: string, signal: AbortSignal, init: RequestInit = {}) {
    return fetch(url, { ...init, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal });
}

function wellKnown(url: URL, name: string) {
    return url.origin + '/.well-known/' + name + (url.pathname === '/' ? '' : url.pathname);
}

export async function discoverOAuth(address: string, signal: AbortSignal): Promise<Grant> {
    const resource = address.replace(/\/$/, '');
    const platform = window.NativeShell?.oauth?.platform ?? 'web';
    const response = await request(wellKnown(https(resource, true), 'oauth-protected-resource'), signal);
    if (!response.ok) throw invalid();
    const metadata = await response.json();
    const clientId = metadata.jellyfin_client_ids?.[platform];
    const issuer = metadata.authorization_servers?.[0];
    if (metadata.resource !== resource || !clientId || !metadata.scopes_supported?.length || !Array.isArray(metadata.authorization_servers)) throw invalid();
    const base = https(issuer, true);
    let config = await request(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration', signal);
    if (config.status === 404) config = await request(wellKnown(base, 'oauth-authorization-server'), signal);
    if (!config.ok) throw invalid();
    const provider = await config.json();
    if (provider.issuer !== issuer) throw invalid();
    const tv = platform === 'desktoptv';
    if (!tv && provider.code_challenge_methods_supported && !provider.code_challenge_methods_supported.includes('S256')) throw invalid();
    return {
        resource,
        issuer,
        platform,
        clientId,
        scope: metadata.scopes_supported.join(' '),
        tokenUrl: https(provider.token_endpoint).href,
        authorizeUrl: https(tv ? provider.device_authorization_endpoint : provider.authorization_endpoint).href,
        automatic: metadata.jellyfin_auto_login === true && platform === 'web' && resource === window.location.origin,
        requireIssuer: provider.authorization_response_iss_parameter_supported === true
    };
}

function base64Url(bytes: Uint8Array) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function randomValue() {
    return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function webCallback(url: string, popup: Window, state: string, signal: AbortSignal) {
    return new Promise<string>((resolve, reject) => {
        const channel = new BroadcastChannel('jellyfin-oauth-' + state);
        const abort = () => {
            channel.close();
            reject(invalid());
        };
        channel.onmessage = e => {
            channel.close();
            signal.removeEventListener('abort', abort);
            resolve(e.data);
        };
        signal.addEventListener('abort', abort, { once: true });
        popup.location.replace(url);
    });
}

function readCode(callback: string, redirect: string, state: string, grant: Grant) {
    const url = new URL(callback);
    const params = new URLSearchParams(url.search);
    url.search = '';
    if (url.href !== redirect || params.getAll('state').length !== 1 || params.get('state') !== state
        || params.has('error') || params.getAll('code').length !== 1 || !params.get('code')
        || params.getAll('iss').length > 1 || ((grant.requireIssuer || params.has('iss')) && params.get('iss') !== grant.issuer)) {
        throw invalid();
    }
    return params.get('code') as string;
}

async function authorizationCode(grant: Grant, signal: AbortSignal) {
    const native = window.NativeShell?.oauth;
    // Automatic entry cannot rely on browser popup permission.
    if (grant.automatic) {
        const key = 'jellyfin.oidc.pending';
        const saved = sessionStorage.getItem(key);
        sessionStorage.removeItem(key);
        const redirect = grant.resource + '/web/oauth-callback.html';
        if (saved) {
            const prior = JSON.parse(saved);
            if (prior.callback) {
                if (prior.expires <= Date.now() || prior.client !== grant.clientId || prior.issuer !== grant.issuer) throw invalid();
                const code = readCode(prior.callback, redirect, prior.state, grant);
                const body = new URLSearchParams({
                    grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: grant.clientId,
                    code_verifier: prior.verifier, resource: grant.resource
                });
                const result = await request(grant.tokenUrl, signal, { method: 'POST', body });
                if (!result.ok) throw invalid();
                return { tokens: await result.json() as TokenResponse, nonce: prior.nonce as string };
            }
        }
        const verifier = randomValue();
        const state = randomValue();
        const nonce = randomValue();
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
        if (signal.aborted) throw invalid();
        const target = new URL(grant.authorizeUrl);
        target.search = new URLSearchParams({
            response_type: 'code', client_id: grant.clientId, redirect_uri: redirect, scope: grant.scope,
            resource: grant.resource, state, nonce, code_challenge: base64Url(new Uint8Array(digest)), code_challenge_method: 'S256'
        }).toString();
        sessionStorage.setItem(key, JSON.stringify({
            verifier, state, nonce, issuer: grant.issuer, client: grant.clientId,
            expires: Date.now() + 900000, returnTo: window.location.href
        }));
        sessionStorage.setItem('jellyfin.oidc.attempted', '1');
        window.location.replace(target.href);
        return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(invalid()), { once: true }));
    }
    // Reserve the window during the user gesture, before asynchronous hashing.
    const popup = native ? null : window.open('about:blank', '_blank', 'popup,width=560,height=740');
    if (popup) popup.opener = null;
    if (!native && !popup) throw invalid();
    try {
        const verifier = randomValue();
        const state = randomValue();
        const nonce = grant.scope.split(' ').includes('openid') ? randomValue() : undefined;
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
        const redirect = native?.redirectUri ? await native.redirectUri(state) : new URL('oauth-callback.html', document.baseURI).href;
        if (!redirect || signal.aborted) throw invalid();
        const url = new URL(grant.authorizeUrl);
        const params = {
            response_type: 'code', client_id: grant.clientId, redirect_uri: redirect,
            scope: grant.scope, resource: grant.resource, state,
            code_challenge: base64Url(new Uint8Array(digest)), code_challenge_method: 'S256'
        };
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
        if (nonce) url.searchParams.set('nonce', nonce);
        const callback = popup ? await webCallback(url.href, popup, state, signal) : await native?.authorize?.(url.href, state, signal);
        if (!callback) throw invalid();
        const code = readCode(callback, redirect, state, grant);
        const body = new URLSearchParams({
            grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: grant.clientId,
            code_verifier: verifier, resource: grant.resource
        });
        const result = await request(grant.tokenUrl, signal, { method: 'POST', body });
        if (!result.ok) throw invalid();
        return { tokens: await result.json() as TokenResponse, nonce };
    } finally {
        popup?.close();
    }
}

function delay(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(invalid());
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', abort);
            resolve();
        }, ms);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
    });
}

type ShowCode = (url: string, code: string) => void;

async function deviceCode(grant: Grant, signal: AbortSignal, show: ShowCode) {
    const params = { client_id: grant.clientId, resource: grant.resource };
    const response = await request(grant.authorizeUrl, signal, {
        method: 'POST', body: new URLSearchParams({ ...params, scope: grant.scope })
    });
    if (!response.ok) throw invalid();
    const device = await response.json();
    let interval = device.interval ?? 5;
    if (!device.user_code || !device.device_code || !Number.isSafeInteger(device.expires_in) || device.expires_in <= 0
        || !Number.isSafeInteger(interval) || interval <= 0) throw invalid();
    const deadline = Date.now() + device.expires_in * 1000;
    show(https(device.verification_uri).href, device.user_code);

    while (!signal.aborted && Date.now() < deadline) {
        await delay(Math.min(interval * 1000, deadline - Date.now()), signal);
        if (Date.now() >= deadline) break;
        const result = await request(grant.tokenUrl, signal, {
            method: 'POST',
            body: new URLSearchParams({
                ...params, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device.device_code
            })
        });
        const tokens: TokenResponse = await result.json();
        if (result.ok && !tokens.error && Date.now() < deadline) return { tokens, nonce: undefined };
        if (tokens.error === 'slow_down') interval += 5;
        else if (tokens.error !== 'authorization_pending') throw invalid();
    }
    throw invalid();
}

export async function signInOAuth(api: Api, grant: Grant, signal: AbortSignal, show: ShowCode): Promise<AuthenticationResult> {
    const { tokens, nonce } = grant.platform === 'desktoptv' ?
        await deviceCode(grant, signal, show) :
        await authorizationCode(grant, signal);
    if (tokens.token_type?.toLowerCase() !== 'bearer' || !tokens.access_token || signal.aborted
        || api.basePath.replace(/\/$/, '') !== grant.resource) throw invalid();
    const result = await request(grant.resource + '/Users/AuthenticateWithOAuth', signal, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tokens.access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            App: api.clientInfo.name, AppVersion: api.clientInfo.version,
            DeviceId: api.deviceInfo.id, DeviceName: api.deviceInfo.name,
            Platform: grant.platform, IdToken: tokens.id_token, Nonce: nonce
        })
    });
    if (!result.ok) throw invalid();
    return result.json();
}
/* eslint-enable compat/compat */
/* eslint-enable @typescript-eslint/naming-convention */
