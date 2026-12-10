import { Type } from '@vendure/common/lib/shared-types';
import { describe, expect, it } from 'vitest';

import { CustomFieldConfig, CustomFields } from '../config/custom-field/custom-field-types';

import { coreEntitiesMap } from './entities';
import { validateCustomFieldsConfig } from './validate-custom-fields-config';

describe('validateCustomFieldsConfig()', () => {
    const allEntities = Object.values(coreEntitiesMap) as Array<Type<any>>;

    it('valid config', () => {
        const config: CustomFields = {
            Product: [
                { name: 'foo', type: 'string' },
                { name: 'bar', type: 'localeString' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(true);
        expect(result.errors.length).toBe(0);
    });

    it('invalid localeString', () => {
        const config: CustomFields = {
            User: [
                { name: 'foo', type: 'string' },
                { name: 'bar', type: 'localeString' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(['User entity does not support custom fields of type "localeString"']);
    });

    // #5328 - a localeText custom field must be rejected on non-localized entities, like localeString
    it('invalid localeText', () => {
        const config: CustomFields = {
            User: [
                { name: 'foo', type: 'string' },
                { name: 'bar', type: 'localeText' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(['User entity does not support custom fields of type "localeText"']);
    });

    it('valid localeText on a translatable entity', () => {
        const config: CustomFields = {
            Product: [
                { name: 'foo', type: 'string' },
                { name: 'bar', type: 'localeText' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(true);
        expect(result.errors.length).toBe(0);
    });

    // #5197 - Seller should accept localized custom fields
    it('valid localeString and localeText on Seller', () => {
        const config: CustomFields = {
            Seller: [
                { name: 'tagline', type: 'localeString' },
                { name: 'description', type: 'localeText' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.errors).toEqual([]);
        expect(result.valid).toBe(true);
    });

    it('valid names', () => {
        const config: CustomFields = {
            User: [
                { name: 'love2code', type: 'string' },
                { name: 'snake_case', type: 'string' },
                { name: 'camelCase', type: 'string' },
                { name: 'SHOUTY', type: 'string' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(true);
        expect(result.errors).toEqual([]);
    });

    it('invalid names', () => {
        const config: CustomFields = {
            User: [
                { name: '2cool', type: 'string' },
                { name: 'has space', type: 'string' },
                { name: 'speci@alChar', type: 'string' },
                { name: 'has-dash', type: 'string' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'User entity has an invalid custom field name: "2cool"',
            'User entity has an invalid custom field name: "has space"',
            'User entity has an invalid custom field name: "speci@alChar"',
            'User entity has an invalid custom field name: "has-dash"',
        ]);
    });

    it('duplicate names', () => {
        const config: CustomFields = {
            User: [
                { name: 'foo', type: 'string' },
                { name: 'bar', type: 'string' },
                { name: 'baz', type: 'string' },
                { name: 'foo', type: 'boolean' },
                { name: 'bar', type: 'boolean' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'User entity has duplicated custom field name: "foo"',
            'User entity has duplicated custom field name: "bar"',
        ]);
    });

    it('duplicate names in translation', () => {
        const config: CustomFields = {
            Product: [
                { name: 'foo', type: 'string' },
                { name: 'bar', type: 'string' },
                { name: 'baz', type: 'string' },
                { name: 'foo', type: 'localeString' },
                { name: 'bar', type: 'boolean' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity has duplicated custom field name: "foo"',
            'Product entity has duplicated custom field name: "bar"',
        ]);
    });

    it('name conflict with existing fields', () => {
        const config: CustomFields = {
            Product: [{ name: 'createdAt', type: 'string' }],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(['Product entity already has a field named "createdAt"']);
    });

    it('name conflict with existing fields in translation', () => {
        const config: CustomFields = {
            Product: [{ name: 'name', type: 'string' }],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(['Product entity already has a field named "name"']);
    });

    it('name conflict with relation id property', () => {
        const config: CustomFields = {
            Product: [
                { name: 'owner', type: 'relation', entity: coreEntitiesMap.User, list: false },
                { name: 'ownerId', type: 'string' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity has a custom field "ownerId" which conflicts with the id property of the relation custom field "owner"',
        ]);
    });

    it('name conflict with list relation id property', () => {
        const config: CustomFields = {
            Product: [
                { name: 'owner', type: 'relation', entity: coreEntitiesMap.User, list: true },
                { name: 'ownerIds', type: 'string' },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity has a custom field "ownerIds" which conflicts with the id property of the relation custom field "owner"',
        ]);
    });

    it('non-nullable must have defaultValue', () => {
        const config: CustomFields = {
            Product: [{ name: 'foo', type: 'string', nullable: false }],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity custom field "foo" is non-nullable and must have a defaultValue',
        ]);
    });

    it('rejects an eager relation to the entity it is defined on', () => {
        const config: CustomFields = {
            Product: [
                { name: 'related', type: 'relation', entity: coreEntitiesMap.Product, eager: true },
                { name: 'lazyRelated', type: 'relation', entity: coreEntitiesMap.Product },
                { name: 'variant', type: 'relation', entity: coreEntitiesMap.ProductVariant, eager: true },
            ],
        };
        const result = validateCustomFieldsConfig(config, allEntities);

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity custom field "related" is an eager relation to Product itself, which TypeORM cannot load. Remove "eager: true".',
        ]);
    });

    it('rejects an index on a list field assembled dynamically', () => {
        const fields = [{ name: 'tags', type: 'string', list: true, index: true }];
        const config: CustomFields = { Product: fields as CustomFieldConfig[] };
        const result = validateCustomFieldsConfig(config, allEntities, 'postgres');

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity custom field "tags" cannot be indexed because list fields are stored as JSON',
        ]);
    });

    it('rejects an index on a struct field assembled dynamically', () => {
        const fields = [
            {
                name: 'dimensions',
                type: 'struct',
                index: true,
                fields: [{ name: 'width', type: 'int' }],
            },
        ];
        const config: CustomFields = { Product: fields as CustomFieldConfig[] };
        const result = validateCustomFieldsConfig(config, allEntities, 'postgres');

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity custom field "dimensions" cannot be indexed because struct fields are stored as JSON',
        ]);
    });

    it('rejects an index on a secret field', () => {
        const config: CustomFields = {
            Product: [{ name: 'token', type: 'string', secret: true, index: true }],
        };
        const result = validateCustomFieldsConfig(config, allEntities, 'postgres');

        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
            'Product entity custom field "token" cannot be indexed because secret fields are stored as encrypted unbounded text',
        ]);
    });

    it.each(['mysql', 'mariadb'] as const)(
        'rejects indexes and unique constraints on text fields for %s',
        dbEngine => {
            const config: CustomFields = {
                Product: [
                    { name: 'indexedNotes', type: 'text', index: true },
                    { name: 'uniqueNotes', type: 'text', unique: true },
                ],
            };
            const result = validateCustomFieldsConfig(config, allEntities, dbEngine);

            expect(result.valid).toBe(false);
            expect(result.errors).toEqual([
                `Product entity custom field "indexedNotes" cannot be indexed or unique on ${dbEngine} because text fields are stored as longtext`,
                `Product entity custom field "uniqueNotes" cannot be indexed or unique on ${dbEngine} because text fields are stored as longtext`,
            ]);
        },
    );

    it('allows an index on a text field for postgres', () => {
        const config: CustomFields = {
            Product: [{ name: 'notes', type: 'text', index: true }],
        };
        const result = validateCustomFieldsConfig(config, allEntities, 'postgres');

        expect(result.valid).toBe(true);
        expect(result.errors).toEqual([]);
    });

    describe("scope: 'store'", () => {
        it('accepts Store-scoped fields on an entity with a channel assignment entity', () => {
            const config: CustomFields = {
                Product: [
                    { name: 'note', type: 'string', scope: 'store', nullable: true },
                    {
                        name: 'featured',
                        type: 'relation',
                        entity: coreEntitiesMap.Asset,
                        scope: 'store',
                    },
                ],
            };
            expect(validateCustomFieldsConfig(config, allEntities)).toEqual({ valid: true, errors: [] });
        });

        it('rejects the old scope name "channel" and unknown scopes', () => {
            const config = {
                Product: [
                    { name: 'old', type: 'string', scope: 'channel', nullable: true },
                    { name: 'unknown', type: 'string', scope: 'market', nullable: true },
                ],
            } as unknown as CustomFields;
            expect(validateCustomFieldsConfig(config, allEntities).errors).toEqual([
                'Product entity custom field "old" has scope "channel", which has been renamed to "store"',
                'Product entity custom field "unknown" has scope "market", but the scope must be "global" or "store"',
            ]);
        });

        it("rejects a Listing field with the name of a ProductVariant's Store-scoped field", () => {
            const config: CustomFields = {
                ProductVariant: [{ name: 'note', type: 'string', scope: 'store', nullable: true }],
                Listing: [
                    { name: 'note', type: 'string', nullable: true },
                    { name: 'sellerSku', type: 'string', nullable: true },
                ],
            };
            expect(validateCustomFieldsConfig(config, allEntities).errors).toEqual([
                'The Listing custom field "note" has the name of a Store-scoped custom field of ' +
                    'ProductVariant, whose values the Listing table holds too. Rename one of them',
            ]);
        });

        it('rejects Store-scoped fields on an entity without a channel assignment entity', () => {
            const config: CustomFields = {
                User: [{ name: 'note', type: 'string', scope: 'store' }],
            };
            expect(validateCustomFieldsConfig(config, allEntities).errors).toEqual([
                'User entity custom field(s) "note" have scope "store", but the entity has no channel ' +
                    'assignment entity (declared with @ChannelAssignmentEntity or @StoreAssignmentEntity)',
            ]);
        });

        it('accepts struct fields, list fields, list relations, unique and secret fields', () => {
            const config: CustomFields = {
                Product: [
                    {
                        name: 'structured',
                        type: 'struct',
                        fields: [{ name: 'a', type: 'string' }],
                        scope: 'store',
                    },
                    { name: 'tags', type: 'string', list: true, scope: 'store' },
                    { name: 'uniqueValue', type: 'string', unique: true, scope: 'store' },
                    { name: 'hidden', type: 'string', secret: true, scope: 'store' },
                    {
                        name: 'many',
                        type: 'relation',
                        entity: coreEntitiesMap.Asset,
                        list: true,
                        scope: 'store',
                    },
                ],
            };
            expect(validateCustomFieldsConfig(config, allEntities).errors).toEqual([]);
        });

        it('rejects nullable: false on lists and relations, and onDelete which would affect the assignment row', () => {
            const config: CustomFields = {
                Product: [
                    { name: 'tags', type: 'string', list: true, nullable: false, scope: 'store' },
                    {
                        name: 'banner',
                        type: 'relation',
                        entity: coreEntitiesMap.Asset,
                        nullable: false,
                        scope: 'store',
                    },
                    {
                        name: 'gallery',
                        type: 'relation',
                        entity: coreEntitiesMap.Asset,
                        list: true,
                        onDelete: 'NO ACTION',
                        scope: 'store',
                    },
                    {
                        name: 'cascading',
                        type: 'relation',
                        entity: coreEntitiesMap.Asset,
                        onDelete: 'CASCADE',
                        scope: 'store',
                    },
                ],
            };
            const errors = validateCustomFieldsConfig(config, allEntities).errors;
            // Other rules may report on the same fields too
            expect(errors).toEqual(
                expect.arrayContaining([
                    expect.stringContaining(
                        '"tags" has scope "store", which does not support "nullable: false"',
                    ),
                    expect.stringContaining(
                        '"banner" has scope "store", which does not support "nullable: false"',
                    ),
                    expect.stringContaining(
                        `"gallery" has scope "store", which only supports "onDelete: 'CASCADE'" on a list relation`,
                    ),
                    expect.stringContaining(
                        `"cascading" has scope "store", which does not support "onDelete: 'CASCADE'"`,
                    ),
                ]),
            );
        });

        it('rejects the field types and options which are not supported', () => {
            const config: CustomFields = {
                Product: [{ name: 'localized', type: 'localeString', scope: 'store' }],
            };
            expect(validateCustomFieldsConfig(config, allEntities).errors).toEqual([
                'Product entity custom field "localized" has scope "store", which does not support type "localeString"',
            ]);
        });
    });
});
