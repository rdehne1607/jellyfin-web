/* eslint-disable @typescript-eslint/naming-convention -- Fixtures match OAuth wire format. */
/* eslint-disable compat/compat -- These tests run in jsdom. */
import { webcrypto } from 'node:crypto';
import type { Api } from '@jellyfin/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverOAuth, signInOAuth } from './index';

const resource = 'https://media.example/jellyfin';
const issuer = 'https://id.example/tenant';
const api = {
    basePath: resource,
    clientInfo: { name: 'Jellyfin', version: '1' },
    deviceInfo: { id: '123', name: 'test' }
} as Api;
const metadata = {
    resource, authorization_servers: [ issuer ], scopes_supported: [ 'openid', 'jellyfin' ],
    jellyfin_client_ids: { web: 'browser', desktop: 'desktop', ios: 'ios', android: 'android', desktoptv: 'tv' }
};
const provider = {
    issuer, token_endpoint: issuer + '/token', authorization_endpoint: issuer + '/authorize',
    device_authorization_endpoint: issuer + '/device'
};
const tokens = { access_token: 'grant', id_token: 'signed', token_type: 'Bearer' };
const device = { verification_uri: issuer + '/verify', device_code: 'secret', user_code: 'ABC', expires_in: 30 };

function fixture(...responses: unknown[]) {
    const fetch = vi.fn<typeof window.fetch>();
    for (const body of responses) {
        const error = body && typeof body === 'object' && 'error' in body;
        fetch.mockResolvedValueOnce(Response.json(body, { status: error ? 400 : 200 }));
    }
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('crypto', webcrypto);
    return fetch;
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete window.NativeShell;
});

describe('OAuth sign-in', () => {
    it('binds discovery to the exact resource and issuer', async () => {
        const signal = new AbortController().signal;
        const fetch = fixture({ ...metadata, resource: resource + '/other' }, metadata, { ...provider, issuer: 'https://other.example' });
        await expect(discoverOAuth(resource, signal)).rejects.toThrow();
        expect(fetch).toHaveBeenCalledTimes(1);
        await expect(discoverOAuth(resource, signal)).rejects.toThrow();
        expect(fetch.mock.calls[0][0]).toBe('https://media.example/.well-known/oauth-protected-resource/jellyfin');
        expect(fetch.mock.calls[2][0]).toBe(issuer + '/.well-known/openid-configuration');
        await expect(discoverOAuth('http://media.example', signal)).rejects.toThrow();
    });

    it.each([
        [ 'desktop', 'http://127.0.0.1:8888/oauth/callback' ],
        [ 'ios', 'org.jellyfin.expo:/oauth/callback' ],
        [ 'android', 'org.jellyfin.mobile://oauth/callback' ]
    ])('uses a bound S256 verifier for %s', async (platform, redirect) => {
        const fetch = fixture(metadata, provider, tokens, { ServerId: 'server' });
        let params = new URLSearchParams();
        vi.stubGlobal('NativeShell', { oauth: {
            platform, redirectUri: () => redirect,
            authorize: (url: string) => {
                params = new URL(url).searchParams;
                return redirect + '?code=one&state=' + params.get('state');
            }
        } });
        const signal = new AbortController().signal;
        const result = await signInOAuth(api, await discoverOAuth(resource, signal), signal, vi.fn());
        expect(result.ServerId).toBe('server');
        expect(params.get('code_challenge_method')).toBe('S256');
        expect(params.get('nonce')).toHaveLength(43);
        expect(params.get('client_id')).toBe(platform);
        expect(params.get('code_verifier')).toBeNull();
        const form = fetch.mock.calls[2][1]?.body as URLSearchParams;
        const verifier = form.get('code_verifier') as string;
        const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
        expect(Buffer.from(digest).toString('base64url')).toBe(params.get('code_challenge'));
        expect(form.get('grant_type')).toBe('authorization_code');
        expect(form.get('redirect_uri')).toBe(redirect);
        expect(fetch.mock.calls[3][0]).toBe(resource + '/Users/AuthenticateWithOAuth');
        expect(fetch.mock.calls[3][1]?.headers).toMatchObject({ Authorization: 'Bearer grant' });
        expect(JSON.parse(String(fetch.mock.calls[3][1]?.body))).toMatchObject({ Nonce: params.get('nonce'), IdToken: 'signed' });
    });

    it('receives the browser callback on a state-specific same-origin channel', async () => {
        const fetch = fixture(metadata, provider, tokens, { ServerId: 'server' });
        vi.spyOn(document, 'baseURI', 'get').mockReturnValue(resource + '/web/index.html');
        const channels = new Map<string, { onmessage: (e: { data: string }) => void }>();
        vi.stubGlobal('BroadcastChannel', class {
            name: string;
            onmessage = vi.fn();
            close = vi.fn();
            constructor(name: string) {
                this.name = name;
                channels.set(name, this);
            }
        });
        const replace = vi.fn((url: string) => {
            const params = new URL(url).searchParams;
            const state = params.get('state');
            expect(params.get('redirect_uri')).toBe(resource + '/web/oauth-callback.html');
            expect(params.get('client_id')).toBe('browser');
            const channel = channels.get('jellyfin-oauth-' + state);
            if (!channel) throw new Error('Missing callback channel');
            channel.onmessage({ data: params.get('redirect_uri') + '?code=ok&state=' + state });
        });
        vi.stubGlobal('open', () => ({ location: { replace }, close: vi.fn() }));
        const signal = new AbortController().signal;
        await signInOAuth(api, await discoverOAuth(resource, signal), signal, vi.fn());
        expect(replace).toHaveBeenCalledOnce();
        expect(fetch).toHaveBeenCalledTimes(4);
    });

    it('rejects unrelated callbacks without sending a code', async () => {
        const fetch = fixture(metadata, provider);
        const redirect = 'http://127.0.0.1:8888/oauth/callback';
        vi.stubGlobal('NativeShell', { oauth: {
            platform: 'desktop', redirectUri: () => redirect,
            authorize: () => redirect + '?code=one&state=wrong'
        } });
        const signal = new AbortController().signal;
        await expect(signInOAuth(api, await discoverOAuth(resource, signal), signal, vi.fn())).rejects.toThrow();
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('respects the initial interval, pending response and slow_down on DesktopTV', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('NativeShell', { oauth: { platform: 'desktoptv' } });
        const fetch = fixture(metadata, provider, device, { error: 'authorization_pending' }, { error: 'slow_down' }, tokens, { ServerId: 'server' });
        const signal = new AbortController().signal;
        const show = vi.fn();
        const result = signInOAuth(api, await discoverOAuth(resource, signal), signal, show);
        await vi.advanceTimersByTimeAsync(4999);
        expect(show).toHaveBeenCalledWith(device.verification_uri, 'ABC');
        expect(fetch).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(15000);
        expect(fetch).toHaveBeenCalledTimes(5);
        await vi.advanceTimersByTimeAsync(1);
        expect((await result).ServerId).toBe('server');
        expect((fetch.mock.calls[5][1]?.body as URLSearchParams).get('device_code')).toBe('secret');
    });

    it.each([ 'abort', 'expiry' ])('stops polling on %s', async reason => {
        vi.useFakeTimers();
        vi.stubGlobal('NativeShell', { oauth: { platform: 'desktoptv' } });
        const fetch = fixture(metadata, provider, { ...device, expires_in: 3 });
        const controller = new AbortController();
        const { signal } = controller;
        const result = signInOAuth(api, await discoverOAuth(resource, signal), signal, vi.fn());
        const rejected = expect(result).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(1);
        if (reason === 'abort') controller.abort();
        await vi.advanceTimersByTimeAsync(4000);
        await rejected;
        expect(fetch).toHaveBeenCalledTimes(3);
    });
});
/* eslint-enable compat/compat */
/* eslint-enable @typescript-eslint/naming-convention */
