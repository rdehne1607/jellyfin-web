// Development only. Browsers do not have access to Jellyfin's UDP transport.
// Never return the development machine's LAN list to a remote browser.
const dgram = require('node:dgram');

const loopback = new Set([ '127.0.0.1', '::1' ]);
let currentSearch;

function discover() {
    // eslint-disable-next-line compat/compat -- This middleware runs in Node.js.
    return new Promise(resolve => {
        const socket = dgram.createSocket('udp4');
        const replies = new Map();
        let done = false;
        const timer = setTimeout(finish, 1800);

        function finish() {
            if (done) return;
            done = true;
            clearTimeout(timer);
            socket.close();
            resolve(Array.from(replies.values()));
        }

        socket.once('error', finish);
        socket.on('message', (message, sender) => {
            if (sender.port !== 7359 || message.length > 4096 || replies.size >= 64) return;
            try {
                const { Id, Name, Address } = JSON.parse(message.toString('utf8'));
                if ([ Id, Name, Address ].every(value => typeof value === 'string' && value.length)
                    && !replies.has(Id)) {
                    replies.set(Id, { Id, Name, Address });
                }
            } catch {
                // Ignore malformed datagrams.
            }
        });

        socket.bind(0, '0.0.0.0', () => {
            if (done) return;
            try {
                socket.setBroadcast(true);
            } catch {
                finish();
                return;
            }
            for (const address of [ '127.0.0.1', '255.255.255.255' ]) {
                socket.send('who is JellyfinServer?', 7359, address, () => {
                    // A network may block broadcasts while loopback still works.
                });
            }
        });
    });
}

module.exports = function localServerDiscovery(req, res) {
    const { host, origin } = req.headers;
    const protocol = req.socket.encrypted ? 'https' : 'http';
    const address = req.socket.remoteAddress?.replace(/^::ffff:/, '');
    if (req.method !== 'POST' || !loopback.has(address)
        || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
        || origin !== `${protocol}://${host}`) {
        res.writeHead(403).end();
        return;
    }
    currentSearch ??= discover().finally(() => {
        currentSearch = undefined;
    });
    currentSearch.then(servers => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(servers));
    });
};
