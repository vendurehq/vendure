import type { IncomingMessage } from 'node:http';

/**
 * Whether a request comes from this machine. The dev API serves emails rendered from real database
 * data with no login, so it only answers requests from a loopback address.
 *
 * A reverse proxy on the same machine connects from a loopback address too, so the addresses it
 * forwards (`X-Forwarded-For`, `X-Real-IP`, `Forwarded`) must be loopback addresses as well. A local
 * proxy such as Portless forwards the loopback address of the browser, and passes. A proxy in front
 * of a staging server forwards the address of the visitor, and does not.
 */
export function isLocalRequest(req: IncomingMessage): boolean {
    return [req.socket?.remoteAddress, ...forwardedAddresses(req)].every(isLoopbackAddress);
}

function forwardedAddresses(req: IncomingMessage): Array<string | undefined> {
    const header = (name: string) => [req.headers[name] ?? []].flat().join(',');
    const addresses = [...header('x-forwarded-for').split(','), ...header('x-real-ip').split(',')];
    for (const match of header('forwarded').matchAll(/for=("?)([^;,"]+)\1/gi)) {
        addresses.push(match[2]);
    }
    return addresses.map(address => address.trim()).filter(Boolean);
}

function isLoopbackAddress(address: string | undefined): boolean {
    if (!address) {
        return false;
    }
    // `[::1]:1234` and `127.0.0.1:1234` as the Forwarded header may write them.
    const host = address
        .replace(/^\[([^\]]+)\](:\d+)?$/, '$1')
        .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1')
        .replace(/^::ffff:/i, '')
        .toLowerCase();
    return host === '::1' || host === 'localhost' || /^127\.\d+\.\d+\.\d+$/.test(host);
}
