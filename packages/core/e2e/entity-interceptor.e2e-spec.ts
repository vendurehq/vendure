import { DeletionResult, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ApiInput,
    EntityInterceptor,
    EntityInterceptorUpdateContext,
    mergeConfig,
    Product,
    ProductOption,
    RequestContext,
    Tag,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    EntityInterceptorTestPlugin,
    InterceptedNote,
    PUBLISH_EVENT_VALUE,
    WRITTEN_BY_EVENT_SUBSCRIBER_VALUE,
} from './fixtures/test-plugins/entity-interceptor-test-plugin';
import {
    createTagDocument,
    deleteTagDocument,
    getTagDocument,
    getTagListDocument,
    updateTagDocument,
} from './graphql/admin-definitions';
import {
    createProductOptionGroupDocument,
    deleteProductDocument,
    getProductSimpleDocument,
} from './graphql/shared-definitions';

type Intercepted = Tag | InterceptedNote;

interface InterceptorCall {
    interceptor: string;
    hook: 'willCreate' | 'willUpdate' | 'willDelete';
    entity: string;
    value: string;
    apiInput: ApiInput | undefined;
    update?: EntityInterceptorUpdateContext<Intercepted>;
}

const calls: InterceptorCall[] = [];

const FIRST_REJECTION = 'The first interceptor rejects this value. Use another one.';
const SECOND_REJECTION = 'The second interceptor rejects this value.';

class FirstInterceptor implements EntityInterceptor<Intercepted> {
    entities = [Tag, InterceptedNote];

    async willCreate(ctx: RequestContext, entity: Intercepted) {
        this.record('willCreate', ctx, entity);
        if (entity.value === 'slow') {
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (entity.value === 'blocked-create') {
            return FIRST_REJECTION;
        }
    }

    async willUpdate(
        ctx: RequestContext,
        entity: Intercepted,
        update: EntityInterceptorUpdateContext<Intercepted>,
    ) {
        this.record('willUpdate', ctx, entity, { ...update, before: { ...update.before } });
        if (entity.value === 'blocked-update') {
            return FIRST_REJECTION;
        }
    }

    willDelete(ctx: RequestContext, entity: Intercepted) {
        this.record('willDelete', ctx, entity);
        if (entity.value === 'protected') {
            return FIRST_REJECTION;
        }
    }

    private record(
        hook: InterceptorCall['hook'],
        ctx: RequestContext,
        entity: Intercepted,
        update?: InterceptorCall['update'],
    ) {
        calls.push({
            interceptor: 'first',
            hook,
            entity: entity.constructor.name,
            value: entity.value,
            apiInput: ctx.apiInput,
            ...(update ? { update } : {}),
        });
    }
}

class SecondInterceptor implements EntityInterceptor<Tag> {
    entities = [Tag];

    async willCreate(ctx: RequestContext, tag: Tag) {
        calls.push({
            interceptor: 'second',
            hook: 'willCreate',
            entity: 'Tag',
            value: tag.value,
            apiInput: ctx.apiInput,
        });
        if (tag.value === 'blocked-create' || tag.value === 'blocked-second') {
            return SECOND_REJECTION;
        }
    }
}

const PRODUCT_DELETE_REJECTION = 'Products cannot be deleted.';

class ProductDeleteInterceptor implements EntityInterceptor<Product> {
    entities = [Product];

    willUpdate(
        ctx: RequestContext,
        product: Product,
        { changedFields }: EntityInterceptorUpdateContext<Product>,
    ) {
        if (changedFields.includes('deletedAt')) {
            return PRODUCT_DELETE_REJECTION;
        }
    }
}

const PRODUCT_OPTION_DELETE_REJECTION = 'This product option cannot be deleted.';

class ProductOptionDeleteInterceptor implements EntityInterceptor<ProductOption> {
    entities = [ProductOption];

    willDelete(ctx: RequestContext, option: ProductOption) {
        if (option.code === 'protected-option') {
            return PRODUCT_OPTION_DELETE_REJECTION;
        }
    }
}

describe('EntityInterceptor', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [EntityInterceptorTestPlugin],
            entityOptions: {
                entityInterceptors: [
                    new FirstInterceptor(),
                    new SecondInterceptor(),
                    new ProductDeleteInterceptor(),
                    new ProductOptionDeleteInterceptor(),
                ],
            },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    beforeEach(() => {
        calls.length = 0;
    });

    async function tagValues() {
        const { tags } = await adminClient.query(getTagListDocument);
        return tags.items.map(t => t.value);
    }

    async function createTag(value: string) {
        const { createTag: tag } = await adminClient.query(createTagDocument, { input: { value } });
        return tag;
    }

    async function noteValues() {
        const { interceptedNotes } = await adminClient.query<{ interceptedNotes: Array<{ value: string }> }>(
            getInterceptedNotesDocument,
        );
        return interceptedNotes.map(n => n.value);
    }

    async function createNotes(values: string[]) {
        const { createInterceptedNotes } = await adminClient.query<{
            createInterceptedNotes: Array<{ id: string; value: string }>;
        }>(createInterceptedNotesDocument, { values });
        return createInterceptedNotes;
    }

    describe('core entity', () => {
        it('rejects a create without calling the later interceptors, and saves nothing', async () => {
            await expect(createTag('blocked-create')).rejects.toThrow(FIRST_REJECTION);

            expect(calls.map(c => c.interceptor)).toEqual(['first']);
            expect(await tagValues()).not.toContain('blocked-create');
        });

        it('rejects an update, and saves nothing', async () => {
            const tag = await createTag('before-update');

            await expect(
                adminClient.query(updateTagDocument, { input: { id: tag.id, value: 'blocked-update' } }),
            ).rejects.toThrow(FIRST_REJECTION);

            const { tag: stored } = await adminClient.query(getTagDocument, { id: tag.id });
            expect(stored?.value).toBe('before-update');
        });

        it('rejects a delete, and saves nothing', async () => {
            const tag = await createTag('protected');

            await expect(adminClient.query(deleteTagDocument, { id: tag.id })).rejects.toThrow(
                FIRST_REJECTION,
            );

            const { tag: stored } = await adminClient.query(getTagDocument, { id: tag.id });
            expect(stored?.value).toBe('protected');
        });

        it('sees a soft delete as an update of deletedAt', async () => {
            await expect(adminClient.query(deleteProductDocument, { id: 'T_1' })).rejects.toThrow(
                PRODUCT_DELETE_REJECTION,
            );

            const { product } = await adminClient.query(getProductSimpleDocument, { id: 'T_1' });
            expect(product?.id).toBe('T_1');
        });

        it('returns the rejection as the message of a NOT_DELETED result from a delete which catches errors', async () => {
            const { createProductOptionGroup: group } = await adminClient.query(
                createProductOptionGroupDocument,
                {
                    input: {
                        code: 'intercepted-group',
                        translations: [{ languageCode: LanguageCode.en, name: 'Intercepted group' }],
                        options: [
                            {
                                code: 'protected-option',
                                translations: [{ languageCode: LanguageCode.en, name: 'Protected' }],
                            },
                        ],
                    },
                },
            );

            const { deleteProductOption } = await adminClient.query<{
                deleteProductOption: { result: DeletionResult; message: string | null };
            }>(deleteProductOptionDocument, { id: group.options[0].id });

            expect(deleteProductOption).toEqual({
                result: DeletionResult.NOT_DELETED,
                message: PRODUCT_OPTION_DELETE_REJECTION,
            });
            const { productOptionGroup } = await adminClient.query<{
                productOptionGroup: { options: Array<{ code: string }> };
            }>(getProductOptionGroupOptionsDocument, { id: group.id });
            expect(productOptionGroup.options.map(o => o.code)).toEqual(['protected-option']);
        });
    });

    describe('plugin entity', () => {
        it('rejects a create, and rolls back the writes before it', async () => {
            await expect(createNotes(['written-first', 'blocked-create'])).rejects.toThrow(FIRST_REJECTION);

            expect(await noteValues()).not.toContain('written-first');
        });

        it('rejects an update, and saves nothing', async () => {
            const [note] = await createNotes(['before-update']);

            await expect(
                adminClient.query(updateInterceptedNoteDocument, { id: note.id, value: 'blocked-update' }),
            ).rejects.toThrow(FIRST_REJECTION);

            const values = await noteValues();
            expect(values).toContain('before-update');
            expect(values).not.toContain('blocked-update');
        });

        it('rejects a delete, and saves nothing', async () => {
            const [note] = await createNotes(['protected']);

            await expect(adminClient.query(deleteInterceptedNoteDocument, { id: note.id })).rejects.toThrow(
                FIRST_REJECTION,
            );

            expect(await noteValues()).toContain('protected');
        });

        it('lets a delete through', async () => {
            const [note] = await createNotes(['deletable']);
            calls.length = 0;

            await adminClient.query(deleteInterceptedNoteDocument, { id: note.id });

            expect(await noteValues()).not.toContain('deletable');
            expect(calls).toEqual([
                {
                    interceptor: 'first',
                    hook: 'willDelete',
                    entity: 'InterceptedNote',
                    value: 'deletable',
                    apiInput: {
                        apiType: 'admin',
                        operation: 'deleteInterceptedNote',
                        args: { id: Number(note.id.replace('T_', '')) },
                    },
                },
            ]);
        });
    });

    describe('interceptor input', () => {
        it('gets the API operation and its arguments', async () => {
            await createTag('with-api-input');

            expect(calls[0]).toEqual({
                interceptor: 'first',
                hook: 'willCreate',
                entity: 'Tag',
                value: 'with-api-input',
                apiInput: {
                    apiType: 'admin',
                    operation: 'createTag',
                    args: { input: { value: 'with-api-input' } },
                },
            });
        });

        it('gets the changed fields and their previous values on update', async () => {
            const tag = await createTag('old-value');
            calls.length = 0;

            await adminClient.query(updateTagDocument, { input: { id: tag.id, value: 'new-value' } });

            const tagId = Number(tag.id.replace('T_', ''));
            expect(calls).toEqual([
                {
                    interceptor: 'first',
                    hook: 'willUpdate',
                    entity: 'Tag',
                    value: 'new-value',
                    apiInput: {
                        apiType: 'admin',
                        operation: 'updateTag',
                        args: { input: { id: tagId, value: 'new-value' } },
                    },
                    update: {
                        before: expect.objectContaining({ id: tagId, value: 'old-value' }),
                        changedFields: ['value'],
                    },
                },
            ]);
        });
    });

    describe('API input', () => {
        it('names the Shop API for a Shop API mutation', async () => {
            await shopClient.query(createInterceptedNotesDocument, { values: ['from-shop'] });

            expect(calls.find(c => c.value === 'from-shop')?.apiInput).toEqual({
                apiType: 'shop',
                operation: 'createInterceptedNotes',
                args: { values: ['from-shop'] },
            });
        });

        it('does not run for a write an event subscriber makes outside a transaction', async () => {
            await createNotes([PUBLISH_EVENT_VALUE]);
            await expect
                .poll(() => noteValues(), { timeout: 5000 })
                .toContain(WRITTEN_BY_EVENT_SUBSCRIBER_VALUE);

            expect(calls.map(c => c.value)).not.toContain(WRITTEN_BY_EVENT_SUBSCRIBER_VALUE);
        });

        it('does not run for a mutation without a transaction', async () => {
            await adminClient.query(createInterceptedNoteWithoutTransactionDocument, {
                value: 'without-transaction',
            });

            expect(await noteValues()).toContain('without-transaction');
            expect(calls.map(c => c.value)).not.toContain('without-transaction');
        });

        it('is undefined for a write which no mutation caused', async () => {
            await adminClient.query(interceptedNoteSavedByQueryDocument, { value: 'from-query' });

            const call = calls.find(c => c.value === 'from-query');
            expect(call?.hook).toBe('willCreate');
            expect(call?.apiInput).toBeUndefined();
        });
    });

    describe('requests which run at the same time', () => {
        it('gets the context of its own request while another request writes', async () => {
            const slowRequest = createNotes(['slow', 'blocked-create']);
            await new Promise(resolve => setTimeout(resolve, 100));
            await createNotes(['fast']);

            await expect(slowRequest).rejects.toThrow(FIRST_REJECTION);
            expect(await noteValues()).not.toContain('slow');
            expect(await noteValues()).not.toContain('blocked-create');
            expect(calls.find(c => c.value === 'blocked-create')?.apiInput?.args).toEqual({
                values: ['slow', 'blocked-create'],
            });
            expect(calls.find(c => c.value === 'fast')?.apiInput?.args).toEqual({ values: ['fast'] });
        });

        it('gets the arguments of its own call when a mutation is called twice under aliases', async () => {
            await adminClient.query(gql`
                mutation {
                    a: createTag(input: { value: "alias-a" }) {
                        id
                    }
                    b: createTag(input: { value: "alias-b" }) {
                        id
                    }
                }
            `);

            expect(calls.find(c => c.value === 'alias-b')?.apiInput?.args).toEqual({
                input: { value: 'alias-b' },
            });
        });
    });

    describe('order of interceptors', () => {
        it('lets a change through when every interceptor returns nothing, calling them in order', async () => {
            await createTag('allowed');

            expect(await tagValues()).toContain('allowed');
            expect(calls.map(c => c.interceptor)).toEqual(['first', 'second']);
        });

        it('rejects with a later interceptor when the earlier ones let the change through', async () => {
            await expect(createTag('blocked-second')).rejects.toThrow(SECOND_REJECTION);

            expect(calls.map(c => c.interceptor)).toEqual(['first', 'second']);
            expect(await tagValues()).not.toContain('blocked-second');
        });
    });
});

const getInterceptedNotesDocument = gql`
    query GetInterceptedNotes {
        interceptedNotes {
            id
            value
        }
    }
`;

const createInterceptedNotesDocument = gql`
    mutation CreateInterceptedNotes($values: [String!]!) {
        createInterceptedNotes(values: $values) {
            id
            value
        }
    }
`;

const interceptedNoteSavedByQueryDocument = gql`
    query InterceptedNoteSavedByQuery($value: String!) {
        interceptedNoteSavedByQuery(value: $value) {
            id
        }
    }
`;

const updateInterceptedNoteDocument = gql`
    mutation UpdateInterceptedNote($id: ID!, $value: String!) {
        updateInterceptedNote(id: $id, value: $value) {
            id
            value
        }
    }
`;

const deleteInterceptedNoteDocument = gql`
    mutation DeleteInterceptedNote($id: ID!) {
        deleteInterceptedNote(id: $id)
    }
`;

const createInterceptedNoteWithoutTransactionDocument = gql`
    mutation CreateInterceptedNoteWithoutTransaction($value: String!) {
        createInterceptedNoteWithoutTransaction(value: $value) {
            id
        }
    }
`;

const deleteProductOptionDocument = gql`
    mutation DeleteProductOption($id: ID!) {
        deleteProductOption(id: $id) {
            result
            message
        }
    }
`;

const getProductOptionGroupOptionsDocument = gql`
    query GetProductOptionGroupOptions($id: ID!) {
        productOptionGroup(id: $id) {
            options {
                code
            }
        }
    }
`;
