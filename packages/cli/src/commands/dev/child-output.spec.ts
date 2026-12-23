import { describe, expect, it } from 'vitest';

import { stripAnsi } from '../../shared/strip-ansi.js';

import {
    formatLogLineAsText,
    isReadyLine,
    readChildOutputLine,
    readUrls,
    readyEventUrls,
    startupErrorToDevServerError,
} from './child-output.js';

const now = () => new Date('2026-11-22T10:00:00.000Z');

describe('readChildOutputLine()', () => {
    it('keeps a JSON log line from the DefaultLogger as it is', () => {
        const raw = JSON.stringify({
            ts: '2026-11-22T09:59:59.000Z',
            level: 'warn',
            ctx: 'ErrorHandler',
            msg: 'Not found',
            process: 'server',
            requestId: 'req-1',
            code: 'core.entity-with-id-not-found',
        });

        expect(readChildOutputLine(raw, 'stdout', 'server', now)).toEqual({
            kind: 'log',
            json: true,
            line: JSON.parse(raw),
        });
    });

    it('fills in the process of a JSON log line that has none', () => {
        const raw = JSON.stringify({ ts: '2026-11-22T09:59:59.000Z', level: 'info', msg: 'hi' });
        const read = readChildOutputLine(raw, 'stdout', 'worker', now);

        expect(read.kind === 'log' && read.line.process).toBe('worker');
    });

    it('wraps other stdout lines as info and stderr lines as error, without colours', () => {
        expect(readChildOutputLine('\u001b[32mVITE ready\u001b[39m', 'stdout', 'dashboard', now)).toEqual({
            kind: 'log',
            json: false,
            line: { ts: '2026-11-22T10:00:00.000Z', level: 'info', msg: 'VITE ready', process: 'dashboard' },
        });
        const stderr = readChildOutputLine('TSError: Unable to compile', 'stderr', 'server', now);
        expect(stderr.line.level).toBe('error');
    });

    it('does not count a plain startup line on stderr as an error', () => {
        const level = (text: string) => readChildOutputLine(text, 'stderr', 'server', now).line.level;

        expect(level('Vendure Cloud local substitutes are active; no cloud infrastructure is in use.')).toBe(
            'warn',
        );
        expect(level('  database: PostgreSQL at 127.0.0.1:5432/vendure')).toBe('warn');
        expect(level('Error: connect ECONNREFUSED 127.0.0.1:5432')).toBe('error');
        expect(level('    at Server.listen (node:net:1)')).toBe('error');
        const crash = [
            '  errno: -111,',
            "  code: 'ECONNREFUSED',",
            "  syscall: 'connect',",
            '}',
            'Node.js v22.1.0',
        ];
        expect(crash.map(level)).toEqual(crash.map(() => 'error'));
    });

    it('wraps JSON that is not a log line', () => {
        const read = readChildOutputLine('{"hello":"world"}', 'stdout', 'server', now);

        expect(read).toMatchObject({ kind: 'log', json: false, line: { msg: '{"hello":"world"}' } });
    });

    it('reads the startup-error event line from @vendure/core', () => {
        const raw = JSON.stringify({
            vendure: 'event',
            event: 'startup-error',
            code: 'core.config.invalid-custom-fields',
            message: 'The custom field "foo" is invalid',
            fix: [{ description: 'Rename the field' }],
        });
        const read = readChildOutputLine(raw, 'stderr', 'server', now);

        expect(read).toEqual({
            kind: 'startup-error',
            event: JSON.parse(raw),
            line: {
                ts: '2026-11-22T10:00:00.000Z',
                level: 'error',
                ctx: 'StartupError',
                msg: 'The custom field "foo" is invalid',
                process: 'server',
                code: 'core.config.invalid-custom-fields',
            },
        });
    });
});

describe('ready event', () => {
    it('reads the ready event line from @vendure/core as an info line, with its URLs', () => {
        const raw = JSON.stringify({
            vendure: 'event',
            event: 'ready',
            process: 'server',
            urls: { admin: 'http://localhost:3000/admin-api', shop: 'http://localhost:3000/shop-api' },
        });
        const read = readChildOutputLine(raw, 'stderr', 'server', now);

        expect(read).toEqual({
            kind: 'ready',
            event: JSON.parse(raw),
            line: {
                ts: '2026-11-22T10:00:00.000Z',
                level: 'info',
                ctx: 'Ready',
                msg: 'The server is ready',
                process: 'server',
            },
        });
        expect(read.kind === 'ready' && readyEventUrls(read.event)).toEqual({
            admin: 'http://localhost:3000/admin-api',
            shop: 'http://localhost:3000/shop-api',
        });
    });

    it('does not read an event for another process as a ready event', () => {
        const raw = JSON.stringify({ vendure: 'event', event: 'ready', process: 'dashboard' });

        expect(readChildOutputLine(raw, 'stderr', 'server', now).kind).toBe('log');
    });

    it('takes the Dashboard URL from the routes', () => {
        expect(
            readyEventUrls({
                vendure: 'event',
                event: 'ready',
                process: 'server',
                routes: [
                    { label: 'GraphiQL', url: 'http://localhost:3000/graphiql' },
                    { label: 'Dashboard UI', url: 'http://localhost:3000/dashboard' },
                ],
            }),
        ).toEqual({ dashboard: 'http://localhost:3000/dashboard' });
    });

    it('leaves out URLs that are not strings', () => {
        expect(
            readyEventUrls({
                vendure: 'event',
                event: 'ready',
                process: 'server',
                urls: { admin: 1 } as any,
            }),
        ).toEqual({});
    });
});

describe('startupErrorToDevServerError()', () => {
    it('keeps a fix that names a command, and drops a malformed command', () => {
        const error = startupErrorToDevServerError(
            {
                vendure: 'event',
                event: 'startup-error',
                code: 'cloud.no-declared-migrations',
                message: 'No migrations are declared',
                fix: [
                    { description: 'Generate a migration', path: ['migrate', 'generate'], input: {} },
                    { description: 'Declare the migrations', path: 'migrate' as any, input: {} },
                    { nope: true } as any,
                ],
            },
            'server',
        );

        expect(error).toEqual({
            process: 'server',
            code: 'cloud.no-declared-migrations',
            message: 'No migrations are declared',
            fix: [
                { description: 'Generate a migration', path: ['migrate', 'generate'], input: {} },
                { description: 'Declare the migrations' },
            ],
        });
    });
});

describe('isReadyLine()', () => {
    const line = (msg: string) => ({ ts: '', level: 'info' as const, msg });

    it('recognises the ready lines of the server, the worker and Vite', () => {
        expect(isReadyLine('server', line('Vendure server (v4.0.0) now running on port 3000'))).toBe(true);
        expect(isReadyLine('worker', line('Vendure Worker is ready'))).toBe(true);
        expect(isReadyLine('dashboard', line('  VITE v6.3.5  ready in 812 ms'))).toBe(true);
    });

    it('does not take a line of another process as ready', () => {
        expect(isReadyLine('worker', line('Vendure server (v4.0.0) now running on port 3000'))).toBe(false);
        expect(isReadyLine('server', line('Bootstrapping Vendure Server'))).toBe(false);
    });
});

describe('readUrls()', () => {
    const line = (msg: string) => ({ ts: '', level: 'info' as const, msg });

    it('reads the URLs of the server welcome message', () => {
        expect(readUrls('server', line('Shop API:     http://localhost:3000/shop-api'))).toEqual({
            shop: 'http://localhost:3000/shop-api',
        });
        expect(readUrls('server', line('Admin API:    http://localhost:3000/admin-api'))).toEqual({
            admin: 'http://localhost:3000/admin-api',
        });
        expect(readUrls('server', line('Dashboard UI: http://localhost:3000/dashboard'))).toEqual({
            dashboard: 'http://localhost:3000/dashboard',
        });
        expect(readUrls('server', line('GraphiQL Shop: http://localhost:3000/graphiql/shop'))).toEqual({});
        expect(readUrls('server', line('GraphiQL Admin: http://localhost:3000/graphiql/admin'))).toEqual({});
    });

    it('reads the MCP URL from the exact line the McpPlugin logs', () => {
        expect(readUrls('server', line('Store MCP admin endpoint: http://localhost:3000/mcp/admin'))).toEqual(
            { mcp: 'http://localhost:3000/mcp/admin' },
        );
        expect(readUrls('worker', line('Store MCP admin endpoint: http://localhost:3000/mcp/admin'))).toEqual(
            {},
        );
    });

    it('reads the local URL of the Vite dev server', () => {
        expect(readUrls('dashboard', line('  ➜  Local:   http://localhost:5173/dashboard/'))).toEqual({
            dashboard: 'http://localhost:5173/dashboard/',
        });
    });
});

describe('formatLogLineAsText()', () => {
    it('shows the level, context, code, message and stack', () => {
        const text = stripAnsi(
            formatLogLineAsText({
                ts: '2026-11-22T10:00:00.000Z',
                level: 'error',
                ctx: 'ErrorHandler',
                msg: 'Boom',
                code: 'core.boom',
                stack: 'at x',
            }),
        );

        expect(text).toMatch(/^error .+ - \[ErrorHandler\] \(core\.boom\) Boom\nat x$/);
    });
});
