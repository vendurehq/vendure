import { describe, expect, it } from 'vitest';
import { getLoginRedirect } from './login-redirect.js';

describe('getLoginRedirect', () => {
    it.each([
        ['/dashboard/orders?status=abc123#details', '/dashboard/orders?status=abc123#details'],
        [
            'https://shop.example/dashboard/orders?status=abc123#details',
            '/dashboard/orders?status=abc123#details',
        ],
        [undefined, '/'],
        ['', '/'],
        ['https://evil.example', '/'],
        ['//evil.example/path', '/'],
        ['/\\evil.example/path', '/'],
        ['javascript:alert(1)', '/'],
        ['https://shop.example.evil.example/path', '/'],
        ['https://shop.example@evil.example/path', '/'],
        ['https://shop.example:444/path', '/'],
        ['https://[invalid', '/'],
    ])('safely resolves %s', (input, expected) => {
        expect(getLoginRedirect(input, 'https://shop.example')).toBe(expected);
    });
});
