import { randomUUID } from 'crypto';
import { SocksClient } from 'socks';

// The usual circuit is normally open already, so it answers quickly. Building
// a new one takes several seconds.
const NEW_CIRCUIT_TIMEOUT_MS = 20_000;

// A SOCKS CONNECT to the published onion proves that Tor can reach the hidden
// service and establish its forwarding socket. The hostname file alone does not.
// Tor can keep reusing a circuit that no longer works while the onion is still
// reachable, so a failed attempt is repeated once on a new circuit. `timeout`
// bounds the first attempt; the attempt on a new circuit has its own.
export async function probeOnion(hostname: string, port: number, proxyAddress: string, timeout = 5_000): Promise<void> {
    if (!/^[a-z2-7]{56}\.onion$/.test(hostname)) {
        throw new Error('invalid Tor v3 hostname');
    }
    if (!proxyAddress) {
        throw new Error('Tor SOCKS proxy is not configured');
    }
    const proxy = new URL(`socks5://${proxyAddress}`);
    if (!proxy.hostname || !Number.isInteger(Number(proxy.port)) || Number(proxy.port) < 1 || Number(proxy.port) > 65535) {
        throw new Error('invalid Tor SOCKS proxy address');
    }
    const connect = async (timeout: number, isolation = {}) => {
        const { socket } = await SocksClient.createConnection({
            command: 'connect',
            proxy: { type: 5, host: proxy.hostname, port: Number(proxy.port), ...isolation },
            destination: { host: hostname, port },
            timeout,
        });
        socket.destroy();
    };
    try {
        await connect(timeout);
    } catch {
        // Tor does not share circuits between different SOCKS credentials
        // (IsolateSOCKSAuth, on by default), so unused ones get a new circuit.
        await connect(NEW_CIRCUIT_TIMEOUT_MS, { userId: randomUUID(), password: 'probe' });
    }
}
