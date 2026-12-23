import * as http from 'node:http';

/**
 * Returns whether a Vite dev server runs on the port.
 *
 * Vite can take longer than the timeout to answer, for example while it loads the Dashboard for the
 * first time. A server that accepts the connection but does not answer in time is therefore busy,
 * and counts as running. Without this, the Dashboard's own files would be answered with the
 * getting-started page, and the page would have no styles or would not start.
 *
 * This also holds for another program that accepts connections on the port and never answers. The
 * Dashboard then waits for that program, even when a built Dashboard exists.
 */
export function isViteDevServerRunning(port: number, timeout = 1000): Promise<boolean> {
    return new Promise(resolve => {
        const req = http.request(
            { hostname: 'localhost', port, path: '/', method: 'HEAD', timeout },
            (res: http.IncomingMessage) => {
                resolve(res.statusCode !== undefined && res.statusCode < 400);
            },
        );
        req.on('error', () => resolve(false));
        req.on('timeout', () => {
            const isConnected = req.socket?.connecting === false;
            resolve(isConnected);
            req.destroy();
        });
        req.end();
    });
}
