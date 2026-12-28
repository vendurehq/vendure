import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { isViteDevServerRunning } from './vite-dev-server-check.js';

describe('isViteDevServerRunning()', () => {
    let server: http.Server | undefined;

    afterEach(async () => {
        server?.closeAllConnections();
        await new Promise(resolve => (server ? server.close(resolve) : resolve(undefined)));
        server = undefined;
    });

    async function listen(handler: http.RequestListener): Promise<number> {
        const listening = http.createServer(handler);
        server = listening;
        await new Promise<void>(resolve => listening.listen(0, 'localhost', resolve));
        return (listening.address() as AddressInfo).port;
    }

    it('is true when the server answers', async () => {
        const port = await listen((req, res) => res.writeHead(302, { Location: '/dashboard/' }).end());
        expect(await isViteDevServerRunning(port)).toBe(true);
    });

    it('is true when the server is too busy to answer in time', async () => {
        const port = await listen(() => undefined);
        expect(await isViteDevServerRunning(port, 50)).toBe(true);
    });

    it('is false when the server answers with an error', async () => {
        const port = await listen((req, res) => res.writeHead(404).end());
        expect(await isViteDevServerRunning(port)).toBe(false);
    });

    it('is false when nothing listens on the port', async () => {
        const port = await listen((req, res) => res.end());
        await new Promise(resolve => server?.close(resolve));
        server = undefined;
        expect(await isViteDevServerRunning(port)).toBe(false);
    });
});
