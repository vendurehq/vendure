import { describe, expect, it } from 'vitest';

import { projectArgs } from './command-flags.js';

describe('projectArgs', () => {
    it('passes the project of an input', () => {
        expect(projectArgs({ dir: 'apps/server' })).toEqual(['--dir', 'apps/server']);
    });

    it('passes nothing without a project', () => {
        expect(projectArgs({})).toEqual([]);
        expect(projectArgs({ dir: ' ' })).toEqual([]);
    });
});
