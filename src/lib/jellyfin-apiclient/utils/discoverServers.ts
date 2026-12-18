import type { ServerDiscoveryInfo } from '@jellyfin/sdk/lib/generated-client/models/server-discovery-info';

import { ConnectionMode } from '../connectionMode';

function canUseLocalHost() {
    return typeof __WEBPACK_SERVE__ !== 'undefined' && __WEBPACK_SERVE__
        && [ 'localhost', '127.0.0.1', '[::1]' ].includes(window.location.hostname);
}

export function canDiscoverServers() {
    return !!window.NativeShell?.findServers || canUseLocalHost();
}

async function findServers(): Promise<ServerDiscoveryInfo[]> {
    if (window.NativeShell?.findServers) return window.NativeShell.findServers(2000);
    if (!canUseLocalHost()) return [];

    const response = await fetch('/local-server-discovery', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error'
    });
    return response.ok ? response.json() : [];
}

/** Advertisements are untrusted suggestions. Never merge them into saved credentials. */
export async function discoverServers(saved: { Id?: string }[]) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const replies = await Promise.race([
            findServers(),
            new Promise<ServerDiscoveryInfo[]>(resolve => {
                timer = setTimeout(() => resolve([]), 3500);
            })
        ]);
        const seen = new Set(saved.map(server => server.Id?.toLowerCase()));
        const suggestions = [];
        for (const { Id, Address, Name } of replies) {
            if (!Id || !Address || !Name || seen.has(Id.toLowerCase())) continue;
            try {
                const url = new URL(Address);
                if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) continue;
                seen.add(Id.toLowerCase());
                suggestions.push({
                    Id, Name, LocalAddress: Address, LastConnectionMode: ConnectionMode.Local, Discovered: true
                });
            } catch {
                // Ignore an invalid announcement without losing the rest of the list.
            }
        }
        return suggestions;
    } catch {
        // Local network permission may have been denied.
        return [];
    } finally {
        clearTimeout(timer);
    }
}
