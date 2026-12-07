import { describe, expect, it } from 'vitest';
import { addAdditionalColumns, getAdditionalColumns } from './data-table-extensions.js';

describe('#5768 additional column registration', () => {
    it('merges extensions, with the last same-ID registration winning', () => {
        const first = { header: 'First' };
        const last = { header: 'Last' };
        addAdditionalColumns('merge-5768', undefined, { a: first, b: first });
        addAdditionalColumns('merge-5768', undefined, { b: last, c: last });
        expect(getAdditionalColumns('merge-5768')).toEqual({ a: first, b: last, c: last });
    });
    it('isolates pages and blocks and defaults an omitted block to list-table', () => {
        addAdditionalColumns('scope-5768', undefined, { a: { header: 'Default' } });
        addAdditionalColumns('scope-5768', 'order-table', { b: { header: 'Order' } });
        addAdditionalColumns('other-5768', undefined, { c: { header: 'Other' } });
        expect(Object.keys(getAdditionalColumns('scope-5768', 'list-table'))).toEqual(['a']);
        expect(Object.keys(getAdditionalColumns('scope-5768', 'order-table'))).toEqual(['b']);
        expect(Object.keys(getAdditionalColumns('other-5768'))).toEqual(['c']);
        expect(getAdditionalColumns('scope-5768', 'missing')).toEqual({});
    });
});
