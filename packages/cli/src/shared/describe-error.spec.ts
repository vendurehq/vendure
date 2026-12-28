import { createConnection } from 'node:net';
import { describe, expect, it } from 'vitest';

import { describeError } from './describe-error.js';

function thrownBy(fn: () => unknown): Error {
    try {
        fn();
    } catch (e) {
        return e as Error;
    }
    throw new Error('Nothing was thrown');
}

describe('describeError()', () => {
    it('gives only the message of an ordinary error', () => {
        expect(describeError(new Error('No such table'))).toBe('No such table');
        expect(describeError('text')).toBe('text');
    });

    it('says that an error of JavaScript itself is probably a bug, with its stack', () => {
        const text = describeError(thrownBy(() => Object.keys(undefined as any)));

        expect(text).toMatch(/at .*describe-error\.spec\.ts:\d+/);
        expect(text).toContain('probably a bug');
    });

    it('points at the config for a value that Node.js refuses', () => {
        const text = describeError(thrownBy(() => createConnection({ port: 99999 })));

        expect(text).toContain('99999');
        expect(text).toMatch(/^\s+at /m);
        expect(text).toContain('Check the values in your config');
        expect(text).not.toContain('probably a bug');
    });
});
