import { describe, expect, it } from 'vitest';

import { keepDataOfSameStore } from './widget-scope.js';

const data = { total: 10 };

describe('keepDataOfSameStore', () => {
    it("keeps the data on screen while the same Store's query loads again", () => {
        const placeholder = keepDataOfSameStore('local-scope:store:1');
        expect(placeholder(data, { queryKey: ['widget', 'last-week', 'local-scope:store:1'] })).toBe(data);
    });

    it('drops the data of the Store shown before', () => {
        const placeholder = keepDataOfSameStore('local-scope:store:2');
        expect(
            placeholder(data, { queryKey: ['widget', 'last-week', 'local-scope:store:1'] }),
        ).toBeUndefined();
    });

    it("drops the data of the Dashboard's scope when Home picks a Store", () => {
        const placeholder = keepDataOfSameStore('local-scope:store:2');
        expect(placeholder(data, { queryKey: ['widget', 'last-week', undefined] })).toBeUndefined();
    });

    it("keeps the data in the Dashboard's scope", () => {
        const placeholder = keepDataOfSameStore(undefined);
        expect(placeholder(data, { queryKey: ['widget', 'last-week', undefined] })).toBe(data);
    });

    it('has nothing to keep on the first load', () => {
        expect(keepDataOfSameStore('local-scope:store:1')(undefined, undefined)).toBeUndefined();
    });
});
