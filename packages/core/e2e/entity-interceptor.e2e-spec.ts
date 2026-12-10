import { LanguageCode } from '@vendure/common/lib/generated-types';
import {
    Customer,
    EntityInterceptor,
    EntityInterceptorApiInput,
    EntityInterceptorContext,
    EntityInterceptorUpdateContext,
    Logger,
    mergeConfig,
    PriceListTarget,
    Product,
    ProductOption,
    ProductTranslation,
    RequestContext,
    Session,
    StockLevel,
    Tag,
    TaxCategory,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    EntityInterceptorTestPlugin,
    InterceptedEvent,
    InterceptedNote,
    InterceptedSubEvent,
} from './fixtures/test-plugins/entity-interceptor-test-plugin';
import {
    createTagDocument,
    createTaxCategoryDocument,
    deleteTagDocument,
    deleteTaxCategoryDocument,
    getTagDocument,
    getTagListDocument,
    getTaxCategoryListDocument,
    updateTagDocument,
} from './graphql/admin-definitions';
import { graphql } from './graphql/graphql-admin';
import {
    createCustomerDocument,
    createProductOptionGroupDocument,
    deleteCustomerDocument,
    deleteProductDocument,
    getCustomerDocument,
    getOptionGroupDocument,
    getProductSimpleDocument,
    updateProductDocument,
    updateProductVariantsDocument,
} from './graphql/shared-definitions';

type Intercepted = Tag | InterceptedNote | InterceptedEvent;

interface InterceptorCall {
    interceptor: string;
    hook: 'willCreate' | 'willUpdate' | 'willDelete';
    entity: string;
    value: string;
    apiInput: EntityInterceptorApiInput | undefined;
    update?: Pick<EntityInterceptorUpdateContext<Intercepted>, 'before' | 'changedFields'>;
}

const calls: InterceptorCall[] = [];
const noteUpdates: Array<{ value: string; count: number | null; hits: number; changedFields: string[] }> = [];

const FIRST_REJECTION = 'The first interceptor rejects this value. Use another one.';
const SECOND_REJECTION = 'The second interceptor rejects this value.';

class FirstInterceptor implements EntityInterceptor<Intercepted> {
    entities = [Tag, InterceptedNote, InterceptedSubEvent];

    willCreate(ctx: RequestContext, entity: Intercepted, { apiInput }: EntityInterceptorContext) {
        this.record('willCreate', entity, apiInput);
        if (entity.value === 'blocked-create') {
            return FIRST_REJECTION;
        }
        if (entity.value === 'blocked-without-message') {
            return '';
        }
    }

    async willUpdate(
        ctx: RequestContext,
        entity: Intercepted,
        { apiInput, before, changedFields }: EntityInterceptorUpdateContext<Intercepted>,
    ) {
        this.record('willUpdate', entity, apiInput, { before: { ...before }, changedFields });
        if (entity instanceof InterceptedNote) {
            const { value, count, stats } = entity;
            noteUpdates.push({ value, count, hits: stats.hits, changedFields });
        }
        if (entity.value === 'blocked-update') {
            return FIRST_REJECTION;
        }
    }

    willDelete(ctx: RequestContext, entity: Intercepted, { apiInput }: EntityInterceptorContext) {
        this.record('willDelete', entity, apiInput);
        if (entity.value === 'protected') {
            return FIRST_REJECTION;
        }
    }

    private record(
        hook: InterceptorCall['hook'],
        entity: Intercepted,
        apiInput: EntityInterceptorApiInput | undefined,
        update?: InterceptorCall['update'],
    ) {
        calls.push({
            interceptor: 'first',
            hook,
            entity: entity.constructor.name,
            value: entity.value,
            apiInput,
            ...(update ? { update } : {}),
        });
    }
}

class SecondInterceptor implements EntityInterceptor<Tag> {
    entities = [Tag];

    async willCreate(ctx: RequestContext, tag: Tag, { apiInput }: EntityInterceptorContext) {
        calls.push({
            interceptor: 'second',
            hook: 'willCreate',
            entity: 'Tag',
            value: tag.value,
            apiInput,
        });
        if (tag.value === 'blocked-create' || tag.value === 'blocked-second') {
            return SECOND_REJECTION;
        }
    }
}

const PRODUCT_DELETE_REJECTION = 'Products cannot be deleted.';
const productHooks: string[] = [];

class ProductDeleteInterceptor implements EntityInterceptor<Product> {
    entities = [Product];

    willUpdate() {
        productHooks.push('willUpdate');
    }

    willDelete() {
        productHooks.push('willDelete');
        return PRODUCT_DELETE_REJECTION;
    }
}

const createdSessions: string[] = [];

class SessionInterceptor implements EntityInterceptor<Session> {
    entities = [Session];

    willCreate(ctx: RequestContext, session: Session) {
        createdSessions.push(session.constructor.name);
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

const CUSTOMER_DELETE_REJECTION = 'This customer is synced with the ERP and cannot be deleted.';

class CustomerDeleteInterceptor implements EntityInterceptor<Customer> {
    entities = [Customer];

    willDelete(ctx: RequestContext, customer: Customer) {
        if (customer.emailAddress === 'synced@test.com') {
            return CUSTOMER_DELETE_REJECTION;
        }
    }
}

const PRICE_LIST_TARGET_REJECTION = 'The customer group target cannot be removed from a price list.';
const deletedPriceListTargets: string[] = [];

class PriceListTargetInterceptor implements EntityInterceptor<PriceListTarget> {
    entities = [PriceListTarget];

    willDelete(ctx: RequestContext, target: PriceListTarget) {
        deletedPriceListTargets.push(target.type);
        if (target.type === 'customerGroup') {
            return PRICE_LIST_TARGET_REJECTION;
        }
    }
}

const TRANSLATION_REJECTION = 'This translation is locked.';

class ProductTranslationInterceptor implements EntityInterceptor<ProductTranslation> {
    entities = [ProductTranslation];

    willCreate(ctx: RequestContext, translation: ProductTranslation) {
        if (translation.name === 'Locked translation') {
            return TRANSLATION_REJECTION;
        }
    }
}

const TAX_CATEGORY_REJECTION = 'The locked tax category must stay the default.';
const taxCategoryUpdates: Array<{
    name: string;
    isDefault: boolean;
    before: boolean;
    changedFields: string[];
}> = [];

const TAX_CATEGORY_DELETE_REJECTION = 'This tax category is synced and cannot be deleted.';

class TaxCategoryInterceptor implements EntityInterceptor<TaxCategory> {
    entities = [TaxCategory];

    willUpdate(
        ctx: RequestContext,
        taxCategory: TaxCategory,
        { before, changedFields }: EntityInterceptorUpdateContext<TaxCategory>,
    ) {
        taxCategoryUpdates.push({
            name: taxCategory.name,
            isDefault: taxCategory.isDefault,
            before: !!before.isDefault,
            changedFields,
        });
        if (taxCategory.name === 'Locked default' && !taxCategory.isDefault) {
            return TAX_CATEGORY_REJECTION;
        }
    }

    willDelete(ctx: RequestContext, taxCategory: TaxCategory) {
        if (taxCategory.name === 'Synced tax category') {
            return TAX_CATEGORY_DELETE_REJECTION;
        }
    }
}

const stockLevelUpdates: Array<{ stockOnHand: number; before: number; changedFields: string[] }> = [];

class StockLevelInterceptor implements EntityInterceptor<StockLevel> {
    entities = [StockLevel];

    willUpdate(
        ctx: RequestContext,
        stockLevel: StockLevel,
        { before, changedFields }: EntityInterceptorUpdateContext<StockLevel>,
    ) {
        stockLevelUpdates.push({
            stockOnHand: stockLevel.stockOnHand,
            before: Number(before.stockOnHand),
            changedFields,
        });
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
                    new SessionInterceptor(),
                    new CustomerDeleteInterceptor(),
                    new TaxCategoryInterceptor(),
                    new StockLevelInterceptor(),
                    new PriceListTargetInterceptor(),
                    new ProductTranslationInterceptor(),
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
        taxCategoryUpdates.length = 0;
        stockLevelUpdates.length = 0;
        deletedPriceListTargets.length = 0;
        noteUpdates.length = 0;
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
        it('runs an interceptor for a parent class for its subclasses', async () => {
            createdSessions.length = 0;

            await adminClient.asSuperAdmin();

            expect(createdSessions).toEqual(['AuthenticatedSession']);
        });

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

        it('calls willDelete(), not willUpdate(), for a delete which sets deletedAt', async () => {
            await expect(adminClient.query(deleteProductDocument, { id: 'T_1' })).rejects.toThrow(
                PRODUCT_DELETE_REJECTION,
            );

            expect(productHooks).toEqual(['willDelete']);
            const { product } = await adminClient.query(getProductSimpleDocument, { id: 'T_1' });
            expect(product?.id).toBe('T_1');
        });

        it('rejects the delete of a Customer, which sets deletedAt', async () => {
            const { createCustomer } = await adminClient.query(createCustomerDocument, {
                input: { firstName: 'Synced', lastName: 'Customer', emailAddress: 'synced@test.com' },
            });
            const customerId = (createCustomer as { id: string }).id;

            await expect(adminClient.query(deleteCustomerDocument, { id: customerId })).rejects.toThrow(
                CUSTOMER_DELETE_REJECTION,
            );

            const { customer } = await adminClient.query(getCustomerDocument, { id: customerId });
            expect(customer?.emailAddress).toBe('synced@test.com');
        });

        it('rejects the hard delete of a ProductOption', async () => {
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

            await expect(
                adminClient.query(deleteProductOptionDocument, { id: group.options[0].id }),
            ).rejects.toThrow(PRODUCT_OPTION_DELETE_REJECTION);
            const { productOptionGroup } = await adminClient.query(getOptionGroupDocument, { id: group.id });
            expect(productOptionGroup?.options.map(o => o.code)).toEqual(['protected-option']);
        });

        it('rejects the delete of a row which save() removes from a relation', async () => {
            const groupIds: string[] = [];
            for (const name of ['Wholesale', 'Retail']) {
                const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
                    input: { name },
                });
                groupIds.push(createCustomerGroup.id);
            }
            const targets = groupIds.map(targetId => ({ type: 'customerGroup', targetId }));
            const { createPriceList } = await adminClient.query(createPriceListDocument, {
                input: {
                    owner: { kind: 'STORE', storeId: 'T_1' },
                    name: 'Wholesale',
                    code: 'wholesale',
                    currencyCode: 'USD',
                    targets,
                },
            });

            await expect(
                adminClient.query(updatePriceListDocument, {
                    input: { id: createPriceList.id, targets: [targets[1]] },
                }),
            ).rejects.toThrow(PRICE_LIST_TARGET_REJECTION);

            expect(deletedPriceListTargets).toEqual(['customerGroup']);
            const { priceList } = await adminClient.query(priceListTargetsDocument, {
                id: createPriceList.id,
            });
            expect(priceList.targets).toEqual(targets);
        });

        it('rejects a translation which updateProduct adds with the message of the interceptor', async () => {
            const error = await adminClient
                .query(updateProductDocument, {
                    input: {
                        id: 'T_1',
                        translations: [
                            {
                                languageCode: LanguageCode.de,
                                name: 'Locked translation',
                                slug: 'locked-translation',
                                description: '',
                            },
                        ],
                    },
                })
                .catch(e => e);

            expect(error.response.errors[0]).toMatchObject({
                message: TRANSLATION_REJECTION,
                extensions: { code: 'USER_INPUT_ERROR' },
            });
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

        it('lets a create through when the interceptor returns an empty message', async () => {
            await createNotes(['blocked-without-message']);

            expect(await noteValues()).toContain('blocked-without-message');
        });

        it('calls willUpdate() for a recover(), which clears deletedAt', async () => {
            const [note] = await createNotes(['recoverable']);
            await adminClient.query(softRemoveInterceptedNoteDocument, { id: note.id });
            calls.length = 0;

            await adminClient.query(recoverInterceptedNoteDocument, { id: note.id });

            expect(calls.map(c => `${c.hook} ${c.value}`)).toEqual(['willUpdate recoverable']);
            expect(calls[0].update?.changedFields).toEqual(['deletedAt']);
            expect(await noteValues()).toContain('recoverable');
        });

        it('runs a subclass interceptor for a subclass row inserted through its parent class', async () => {
            await adminClient.query(insertInterceptedSubEventThroughParentDocument, { value: 'sub-event' });

            expect(calls.map(c => `${c.hook} ${c.value}`)).toEqual(['willCreate sub-event']);
        });
    });

    describe('bulk writes', () => {
        it('runs willUpdate() for each row of a bulk update, and rolls back on a rejection', async () => {
            await adminClient.query(createTaxCategoryDocument, {
                input: { name: 'Locked default', isDefault: true },
            });

            await expect(
                adminClient.query(createTaxCategoryDocument, {
                    input: { name: 'New default', isDefault: true },
                }),
            ).rejects.toThrow(TAX_CATEGORY_REJECTION);

            expect(taxCategoryUpdates).toEqual([
                { name: 'Locked default', isDefault: false, before: true, changedFields: ['isDefault'] },
            ]);
            const { taxCategories } = await adminClient.query(getTaxCategoryListDocument);
            expect(taxCategories.items.filter(c => c.isDefault).map(c => c.name)).toEqual(['Locked default']);
            expect(taxCategories.items.map(c => c.name)).not.toContain('New default');
        });

        it('returns an error for a delete mutation which turns other errors into NOT_DELETED', async () => {
            const { createTaxCategory } = await adminClient.query(createTaxCategoryDocument, {
                input: { name: 'Synced tax category', isDefault: false },
            });

            await expect(
                adminClient.query(deleteTaxCategoryDocument, { id: createTaxCategory.id }),
            ).rejects.toThrow(TAX_CATEGORY_DELETE_REJECTION);

            const { taxCategories } = await adminClient.query(getTaxCategoryListDocument);
            expect(taxCategories.items.map(c => c.name)).toContain('Synced tax category');
        });

        it('fails the request when its code catches a rejection, and rolls back its writes', async () => {
            await expect(
                adminClient.query(createInterceptedNotesIgnoringRejectionDocument, {
                    value: 'written-before-ignored-rejection',
                    rejected: 'blocked-create',
                }),
            ).rejects.toThrow(FIRST_REJECTION);

            expect(await noteValues()).not.toContain('written-before-ignored-rejection');
        });

        it('fails commitOpenTransaction() after a rejection in a manual transaction, and saves nothing', async () => {
            await expect(
                adminClient.query(commitInterceptedNotesAfterIgnoredRejectionDocument, {
                    value: 'written-before-manual-commit',
                    rejected: 'blocked-create',
                }),
            ).rejects.toThrow(FIRST_REJECTION);

            expect(await noteValues()).not.toContain('written-before-manual-commit');
        });

        it('keeps the writes of a request which recovers from a rejection in a nested transaction', async () => {
            const { createInterceptedNotesRecoveringInNestedTransaction } = await adminClient.query(
                createInterceptedNotesRecoveringInNestedTransactionDocument,
                { value: 'written-before-nested-rejection', rejected: 'blocked-create' },
            );

            expect(createInterceptedNotesRecoveringInNestedTransaction).toBe(false);
            const values = await noteValues();
            expect(values).toContain('written-before-nested-rejection');
            expect(values).not.toContain('blocked-create');
        });

        it('passes the new value of a bulk increment to willUpdate()', async () => {
            await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: 'T_1', stockOnHand: 42 }],
            });
            stockLevelUpdates.length = 0;

            const { updateProductVariants } = await adminClient.query(updateProductVariantsDocument, {
                input: [{ id: 'T_1', stockOnHand: 50 }],
            });

            expect(updateProductVariants[0]?.stockOnHand).toBe(50);
            expect(stockLevelUpdates).toEqual([
                { stockOnHand: 50, before: 42, changedFields: ['stockOnHand'] },
            ]);
        });

        it('runs willDelete() for each row of a bulk delete, and rolls back on a rejection', async () => {
            await createNotes(['bulk-deletable', 'bulk-deletable', 'protected']);
            calls.length = 0;

            await adminClient.query(bulkDeleteInterceptedNotesDocument, { value: 'bulk-deletable' });
            await expect(
                adminClient.query(bulkDeleteInterceptedNotesDocument, { value: 'protected' }),
            ).rejects.toThrow(FIRST_REJECTION);

            expect(calls.map(c => `${c.hook} ${c.value}`)).toEqual([
                'willDelete bulk-deletable',
                'willDelete bulk-deletable',
                'willDelete protected',
            ]);
            const values = await noteValues();
            expect(values).not.toContain('bulk-deletable');
            expect(values).toContain('protected');
        });

        it('runs the interceptors of a bulk update and a bulk delete also for soft-deleted rows', async () => {
            const [, softDeleted] = await createNotes(['soft-deletable', 'soft-deletable']);
            await adminClient.query(softRemoveInterceptedNoteDocument, { id: softDeleted.id });
            calls.length = 0;

            await adminClient.query(bulkRenameInterceptedNotesDocument, {
                from: 'soft-deletable',
                to: 'soft-renamed',
            });
            await adminClient.query(bulkDeleteInterceptedNotesDocument, { value: 'soft-renamed' });

            expect(calls.map(c => `${c.hook} ${c.value}`)).toEqual([
                'willUpdate soft-renamed',
                'willUpdate soft-renamed',
                'willDelete soft-renamed',
                'willDelete soft-renamed',
            ]);
        });

        it('passes willUpdate() the value a bulk increment stores in an embedded column, and skips a NULL column', async () => {
            await createNotes(['counted']);

            await adminClient.query(incrementInterceptedNotesDocument, {
                value: 'counted',
                propertyPath: 'stats.hits',
                by: 3,
            });
            await adminClient.query(incrementInterceptedNotesDocument, {
                value: 'counted',
                propertyPath: 'count',
                by: 5,
            });

            expect(noteUpdates).toEqual([
                { value: 'counted', count: null, hits: 3, changedFields: ['stats.hits'] },
            ]);
        });

        it('logs a warning for a QueryBuilder update which skips the interceptors', async () => {
            const warn = vi.spyOn(Logger, 'warn');
            try {
                await createNotes(['rename-me']);
                calls.length = 0;

                await adminClient.query(renameInterceptedNotesWithQueryBuilderDocument, {
                    from: 'rename-me',
                    to: 'renamed',
                });

                expect(await noteValues()).toContain('renamed');
                expect(calls).toEqual([]);
                expect(warn).toHaveBeenCalledWith(
                    expect.stringMatching(/^A bulk update of InterceptedNote skipped its EntityInterceptors/),
                    'EntityInterceptor',
                );
            } finally {
                warn.mockRestore();
            }
        });

        // SQLite and sql.js share one connection, so a write through rawConnection is in the transaction
        it.skipIf(['sqljs', 'sqlite'].includes(process.env.DB ?? 'sqljs'))(
            'logs a warning for a write outside the transaction of the request',
            async () => {
                const warn = vi.spyOn(Logger, 'warn');
                try {
                    calls.length = 0;

                    await adminClient.query(createInterceptedNoteThroughRawConnectionDocument, {
                        value: 'raw',
                    });

                    expect(await noteValues()).toContain('raw');
                    expect(calls).toEqual([]);
                    expect(warn).toHaveBeenCalledWith(
                        expect.stringMatching(
                            /^InterceptedNote insert ran outside the transaction of its request/,
                        ),
                        'EntityInterceptor',
                    );
                } finally {
                    warn.mockRestore();
                }
            },
        );
    });

    describe('interceptor input', () => {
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

        it('does not run for a mutation without a transaction', async () => {
            await adminClient.query(createInterceptedNoteWithoutTransactionDocument, {
                value: 'without-transaction',
            });

            expect(await noteValues()).toContain('without-transaction');
            expect(calls.map(c => c.value)).not.toContain('without-transaction');
        });

        it('runs for a save in a manual transaction which has not started', async () => {
            await adminClient.query(createInterceptedNoteBeforeManualTransactionDocument, {
                value: 'before-manual-start',
            });

            expect(calls.map(c => c.value)).toContain('before-manual-start');
        });

        it('is undefined for a write which no mutation caused', async () => {
            await adminClient.query(interceptedNoteSavedByQueryDocument, { value: 'from-query' });

            const call = calls.find(c => c.value === 'from-query');
            expect(call?.hook).toBe('willCreate');
            expect(call?.apiInput).toBeUndefined();
        });

        it('is undefined for a write in withTransaction() without a RequestContext inside a mutation', async () => {
            await adminClient.query(createInterceptedNoteInContextFreeTransactionDocument, {
                value: 'context-free',
            });

            const call = calls.find(c => c.value === 'context-free');
            expect(call?.hook).toBe('willCreate');
            expect(call?.apiInput).toBeUndefined();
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

const bulkDeleteInterceptedNotesDocument = gql`
    mutation BulkDeleteInterceptedNotes($value: String!) {
        bulkDeleteInterceptedNotes(value: $value)
    }
`;

const createInterceptedNotesIgnoringRejectionDocument = gql`
    mutation CreateInterceptedNotesIgnoringRejection($value: String!, $rejected: String!) {
        createInterceptedNotesIgnoringRejection(value: $value, rejected: $rejected)
    }
`;

const commitInterceptedNotesAfterIgnoredRejectionDocument = gql`
    mutation CommitInterceptedNotesAfterIgnoredRejection($value: String!, $rejected: String!) {
        commitInterceptedNotesAfterIgnoredRejection(value: $value, rejected: $rejected)
    }
`;

const createInterceptedNotesRecoveringInNestedTransactionDocument = gql`
    mutation CreateInterceptedNotesRecoveringInNestedTransaction($value: String!, $rejected: String!) {
        createInterceptedNotesRecoveringInNestedTransaction(value: $value, rejected: $rejected)
    }
`;

const createInterceptedNoteThroughRawConnectionDocument = gql`
    mutation CreateInterceptedNoteThroughRawConnection($value: String!) {
        createInterceptedNoteThroughRawConnection(value: $value)
    }
`;

const renameInterceptedNotesWithQueryBuilderDocument = gql`
    mutation RenameInterceptedNotesWithQueryBuilder($from: String!, $to: String!) {
        renameInterceptedNotesWithQueryBuilder(from: $from, to: $to)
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

const createInterceptedNoteBeforeManualTransactionDocument = gql`
    mutation CreateInterceptedNoteBeforeManualTransaction($value: String!) {
        createInterceptedNoteBeforeManualTransaction(value: $value) {
            id
        }
    }
`;

const deleteProductOptionDocument = graphql(`
    mutation DeleteProductOption($id: ID!) {
        deleteProductOption(id: $id) {
            result
            message
        }
    }
`);

const createCustomerGroupDocument = gql`
    mutation CreateCustomerGroup($input: CreateCustomerGroupInput!) {
        createCustomerGroup(input: $input) {
            id
        }
    }
`;

const createPriceListDocument = gql`
    mutation CreatePriceList($input: CreatePriceListInput!) {
        createPriceList(input: $input) {
            id
        }
    }
`;

const updatePriceListDocument = gql`
    mutation UpdatePriceList($input: UpdatePriceListInput!) {
        updatePriceList(input: $input) {
            id
        }
    }
`;

const priceListTargetsDocument = gql`
    query PriceListTargets($id: ID!) {
        priceList(id: $id) {
            targets {
                type
                targetId
            }
        }
    }
`;

const softRemoveInterceptedNoteDocument = gql`
    mutation SoftRemoveInterceptedNote($id: ID!) {
        softRemoveInterceptedNote(id: $id)
    }
`;

const recoverInterceptedNoteDocument = gql`
    mutation RecoverInterceptedNote($id: ID!) {
        recoverInterceptedNote(id: $id)
    }
`;

const bulkRenameInterceptedNotesDocument = gql`
    mutation BulkRenameInterceptedNotes($from: String!, $to: String!) {
        bulkRenameInterceptedNotes(from: $from, to: $to)
    }
`;

const incrementInterceptedNotesDocument = gql`
    mutation IncrementInterceptedNotes($value: String!, $propertyPath: String!, $by: Int!) {
        incrementInterceptedNotes(value: $value, propertyPath: $propertyPath, by: $by)
    }
`;

const createInterceptedNoteInContextFreeTransactionDocument = gql`
    mutation CreateInterceptedNoteInContextFreeTransaction($value: String!) {
        createInterceptedNoteInContextFreeTransaction(value: $value)
    }
`;

const insertInterceptedSubEventThroughParentDocument = gql`
    mutation InsertInterceptedSubEventThroughParent($value: String!) {
        insertInterceptedSubEventThroughParent(value: $value)
    }
`;
