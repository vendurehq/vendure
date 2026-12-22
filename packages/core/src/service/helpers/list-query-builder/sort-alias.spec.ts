import { describe, expect, it } from 'vitest';

import { sortAlias } from './sort-alias';

describe('sortAlias()', () => {
    it('is lower case', () => {
        expect(sortAlias(0, 'channelPriority')).toBe('lqb__sort_0_channelpriority');
    });

    it('differs for properties which differ only by case', () => {
        expect(sortAlias(0, 'channelPriority')).not.toBe(sortAlias(1, 'channelpriority'));
    });
});
