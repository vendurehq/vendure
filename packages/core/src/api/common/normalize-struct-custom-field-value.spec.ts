import { describe, expect, it } from 'vitest';

import { StructCustomFieldConfig } from '../../config/custom-field/custom-field-types';

import { normalizeStructCustomFieldValue } from './normalize-struct-custom-field-value';

describe('normalizeStructCustomFieldValue()', () => {
    const fieldDef: StructCustomFieldConfig = {
        name: 'dimensions',
        type: 'struct',
        fields: [
            { name: 'width', type: 'int' },
            { name: 'label', type: 'string' },
            { name: 'tags', type: 'string', list: true },
        ],
    };

    it('keeps only the declared fields', () => {
        expect(
            normalizeStructCustomFieldValue(fieldDef, {
                width: 40,
                label: 'Oak',
                tags: ['a'],
                legacyDepth: 12,
            }),
        ).toEqual({ width: 40, label: 'Oak', tags: ['a'] });
    });

    it('gives a missing scalar field as null and keeps a stored falsy scalar', () => {
        expect(normalizeStructCustomFieldValue(fieldDef, { width: 0 })).toEqual({
            width: 0,
            label: null,
            tags: [],
        });
    });

    it('gives every field empty for a missing struct', () => {
        const empty = { width: null, label: null, tags: [] };
        expect(normalizeStructCustomFieldValue(fieldDef, null)).toEqual(empty);
        expect(normalizeStructCustomFieldValue(fieldDef, undefined)).toEqual(empty);
    });

    it('gives a list field stored as an array unchanged', () => {
        const tags = ['oak', 'ash'];
        expect(normalizeStructCustomFieldValue(fieldDef, { tags }).tags).toBe(tags);
    });

    it('wraps a list field stored as a single value in an array', () => {
        expect(normalizeStructCustomFieldValue(fieldDef, { tags: 'oak' }).tags).toEqual(['oak']);
    });

    it('gives a missing list field as an empty array', () => {
        expect(normalizeStructCustomFieldValue(fieldDef, {}).tags).toEqual([]);
        expect(normalizeStructCustomFieldValue(fieldDef, { tags: null }).tags).toEqual([]);
    });

    it('gives a list field stored as a falsy value as an empty array', () => {
        expect(normalizeStructCustomFieldValue(fieldDef, { tags: 0 }).tags).toEqual([]);
        expect(normalizeStructCustomFieldValue(fieldDef, { tags: '' }).tags).toEqual([]);
        expect(normalizeStructCustomFieldValue(fieldDef, { tags: false }).tags).toEqual([]);
    });
});
