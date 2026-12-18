import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';

import { isLocalRequest } from './local-request';

function request(remoteAddress: string | undefined, headers: Record<string, string> = {}) {
    return { socket: { remoteAddress }, headers } as unknown as IncomingMessage;
}

describe('isLocalRequest()', () => {
    it.each(['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1'])('accepts %s', address => {
        expect(isLocalRequest(request(address))).toBe(true);
    });

    it.each(['10.0.0.5', '192.168.1.2', '::ffff:10.0.0.5', '2001:db8::1', undefined])(
        'refuses %s',
        address => {
            expect(isLocalRequest(request(address))).toBe(false);
        },
    );

    it('accepts a local proxy that forwards a loopback address', () => {
        expect(
            isLocalRequest(
                request('127.0.0.1', { 'x-forwarded-for': '127.0.0.1', forwarded: 'for="[::1]:51234"' }),
            ),
        ).toBe(true);
    });

    it('refuses a local proxy that forwards another address', () => {
        expect(isLocalRequest(request('127.0.0.1', { 'x-forwarded-for': '203.0.113.7, 127.0.0.1' }))).toBe(
            false,
        );
        expect(isLocalRequest(request('127.0.0.1', { 'x-real-ip': '203.0.113.7' }))).toBe(false);
        expect(isLocalRequest(request('::1', { forwarded: 'for=203.0.113.7;proto=https' }))).toBe(false);
    });
});
