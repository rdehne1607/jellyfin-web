import type { Api } from '@jellyfin/sdk';

const pending = new WeakMap<Api, Promise<number>>();
const MAX_BITRATE = 2147483647;

function sample(api: Api, bytes: number): Promise<number> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', api.basePath + '/Playback/BitrateTest?Size=' + bytes, true);
        xhr.responseType = 'blob';
        xhr.timeout = 1500;
        xhr.setRequestHeader('Authorization', api.authorizationHeader);
        xhr.setRequestHeader('Cache-Control', 'no-cache, no-store');
        const fail = () => reject(new Error('Unavailable or incomplete bitrate sample'));
        xhr.onerror = xhr.onabort = xhr.ontimeout = fail;
        const start = performance.now();
        xhr.onload = () => {
            if (xhr.status !== 200 || xhr.response?.size !== bytes) {
                fail();
                return;
            }
            resolve(bytes * 8000 / Math.max(1, performance.now() - start));
        };
        xhr.send();
    });
}

async function measure(api: Api) {
    const first = await sample(api, 256 * 1024);
    // A larger sample amortizes latency on fast links. Keep the first if it fails.
    const speed = first < 8000000 ? first : await sample(api, 1024 * 1024).catch(() => first);
    const connection = (navigator as Navigator & { connection?: { downlinkMax?: number } }).connection;
    const maxMbps = connection?.downlinkMax;
    const limit = maxMbps && maxMbps > 0 ? maxMbps * 1000000 : Infinity;
    return Math.min(MAX_BITRATE, Math.floor(Math.min(speed, limit) * 0.75));
}

/** Only share concurrent probes on the same server. A failed probe leaves the saved limit intact. */
export function detectBitrate(api: Api, force = false): Promise<number> {
    const current = pending.get(api);
    if (current && !force) return current;
    const result = measure(api).finally(() => {
        if (pending.get(api) === result) pending.delete(api);
    });
    pending.set(api, result);
    return result;
}
