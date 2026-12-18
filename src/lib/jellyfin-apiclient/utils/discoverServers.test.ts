import { afterEach, describe, expect, it, vi } from 'vitest';

import { discoverServers } from './discoverServers';

const cinema = { Id: '123', Name: 'Cinema', Address: 'https://media.local:8920/jellyfin' };

describe('server suggestions', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('keeps advertised base paths and ignores duplicate, saved and invalid addresses', async () => {
        const saved = [ { Id: 'ABC', LocalAddress: 'https://saved.local' } ];
        vi.stubGlobal('NativeShell', { findServers: () => Promise.resolve([
            cinema, cinema, { ...cinema, Id: 'abc' },
            { ...cinema, Id: '3', Address: 'file:///test' },
            { ...cinema, Id: '4', Address: 'invalid' }
        ]) });
        expect(await discoverServers(saved)).toMatchObject([
            { Id: '123', LocalAddress: cinema.Address, Discovered: true }
        ]);
        expect(saved).toEqual([ { Id: 'ABC', LocalAddress: 'https://saved.local' } ]);
    });

    it('returns an empty list without a native bridge or local network permission', async () => {
        expect(await discoverServers([])).toEqual([]);
        vi.stubGlobal('NativeShell', { findServers: () => Promise.reject(new Error('permission denied')) });
        expect(await discoverServers([])).toEqual([]);
    });

    it('requests discovery from the development server on loopback', async () => {
        vi.stubGlobal('__WEBPACK_SERVE__', true);
        const request = vi.fn().mockResolvedValue({ ok: true, json: () => [ cinema ] });
        vi.stubGlobal('fetch', request);
        expect(await discoverServers([])).toMatchObject([ { LocalAddress: cinema.Address } ]);
        expect(request).toHaveBeenCalledWith('/local-server-discovery', expect.objectContaining({
            method: 'POST', credentials: 'omit'
        }));
    });

    it('times out when a native host does not respond', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('NativeShell', { findServers: () => new Promise(() => undefined) });
        const results = discoverServers([]);
        await vi.advanceTimersByTimeAsync(3500);
        expect(await results).toEqual([]);
    });
});
