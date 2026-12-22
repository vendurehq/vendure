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
    const listFieldDef: StructCustomFieldConfig = {
        name: 'dimensions',
        type: 'struct',
        list: true,
        fields: fieldDef.fields,
    };
    const tagsOf = (storedTags: unknown) =>
        (normalizeStructCustomFieldValue(fieldDef, { tags: storedTags }) as { tags: unknown }).tags;

    describe('struct custom field', () => {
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
            expect(tagsOf(tags)).toBe(tags);
        });

        it('wraps a list field stored as a single value in an array', () => {
            expect(tagsOf('oak')).toEqual(['oak']);
        });

        it('gives a missing list field as an empty array', () => {
            expect(normalizeStructCustomFieldValue(fieldDef, {})).toEqual({
                width: null,
                label: null,
                tags: [],
            });
            expect(tagsOf(null)).toEqual([]);
        });

        it('gives a list field stored as a falsy value as an empty array', () => {
            expect(tagsOf(0)).toEqual([]);
            expect(tagsOf('')).toEqual([]);
            expect(tagsOf(false)).toEqual([]);
        });
    });

    describe('list struct custom field', () => {
        it('shapes each stored struct', () => {
            expect(
                normalizeStructCustomFieldValue(listFieldDef, [
                    { width: 40, legacyDepth: 12 },
                    { label: 'Oak', tags: 'a' },
                    null,
                ]),
            ).toEqual([
                { width: 40, label: null, tags: [] },
                { width: null, label: 'Oak', tags: ['a'] },
                { width: null, label: null, tags: [] },
            ]);
        });

        it('wraps a single stored struct in an array', () => {
            expect(normalizeStructCustomFieldValue(listFieldDef, { width: 40 })).toEqual([
                { width: 40, label: null, tags: [] },
            ]);
        });

        it('gives an empty array for a missing or falsy stored value', () => {
            expect(normalizeStructCustomFieldValue(listFieldDef, null)).toEqual([]);
            expect(normalizeStructCustomFieldValue(listFieldDef, undefined)).toEqual([]);
            expect(normalizeStructCustomFieldValue(listFieldDef, 0)).toEqual([]);
            expect(normalizeStructCustomFieldValue(listFieldDef, '')).toEqual([]);
            expect(normalizeStructCustomFieldValue(listFieldDef, false)).toEqual([]);
        });
    });
});
