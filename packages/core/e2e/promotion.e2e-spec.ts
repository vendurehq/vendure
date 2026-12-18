import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    CurrencyCode,
    DeletionResult,
    ErrorCode,
    LanguageCode,
    Permission,
} from '@vendure/common/lib/generated-types';
import { pick } from '@vendure/common/lib/pick';
import {
    ConfigService,
    Promotion,
    type PromotionAction,
    PromotionCondition,
    PromotionOrderAction,
    TransactionalConnection,
} from '@vendure/core';
import {
    CreatedStore,
    createErrorResultGuard,
    createStore,
    createTestEnvironment,
    E2E_DEFAULT_CHANNEL_TOKEN,
    type ErrorResultGuard,
} from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { promotionFragment } from './graphql/fragments-admin';
import type { FragmentOf, ResultOf } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createPromotionDocument,
    createRoleDocument,
    deletePromotionDocument,
    getAdjustmentOperationsDocument,
    getPromotionDocument,
    getPromotionListDocument,
    updatePromotionDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { storeScope } from './utils/role-scope';

type PromotionFragment = FragmentOf<typeof promotionFragment>;
type PromotionListItem = ResultOf<typeof getPromotionListDocument>['promotions']['items'][number];

/* eslint-disable @typescript-eslint/no-non-null-assertion */

describe('Promotion resolver', () => {
    const promoCondition = generateTestCondition('promo_condition');
    const promoCondition2 = generateTestCondition('promo_condition2');
    const promoAction = generateTestAction('promo_action');

    const { server, adminClient } = createTestEnvironment({
        ...testConfig(),
        promotionOptions: {
            promotionConditions: [promoCondition, promoCondition2],
            promotionActions: [promoAction],
        },
    });

    const snapshotProps: Array<keyof PromotionFragment> = [
        'name',
        'actions',
        'conditions',
        'enabled',
        'couponCode',
        'startsAt',
        'endsAt',
    ];

    let promotion: PromotionFragment;

    const promotionGuard: ErrorResultGuard<
        Exclude<ResultOf<typeof createPromotionDocument>['createPromotion'], { errorCode: string }>
    > = createErrorResultGuard(input => !!input.couponCode);

    const updatePromotionGuard: ErrorResultGuard<
        Exclude<ResultOf<typeof updatePromotionDocument>['updatePromotion'], { errorCode: string }>
    > = createErrorResultGuard(input => !!input.couponCode);

    const promotionQueryGuard: ErrorResultGuard<
        NonNullable<ResultOf<typeof getPromotionDocument>['promotion']>
    > = createErrorResultGuard(input => !!input.id);

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('createPromotion', async () => {
        const { createPromotion } = await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                couponCode: 'TEST123',
                startsAt: new Date('2019-10-30T00:00:00.000Z').toISOString(),
                endsAt: new Date('2019-12-01T00:00:00.000Z').toISOString(),
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'test promotion',
                        description: 'a test promotion',
                    },
                ],
                conditions: [
                    {
                        code: promoCondition.code,
                        arguments: [{ name: 'arg', value: '500' }],
                    },
                ],
                actions: [
                    {
                        code: promoAction.code,
                        arguments: [
                            {
                                name: 'facetValueIds',
                                value: '["T_1"]',
                            },
                        ],
                    },
                ],
            },
        });
        promotionGuard.assertSuccess(createPromotion);

        promotion = createPromotion;
        expect(pick(promotion, snapshotProps)).toMatchSnapshot();
    });

    it('createPromotion with no description', async () => {
        const { createPromotion } = await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                couponCode: 'TEST567',
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'test promotion no description',
                        customFields: {},
                    },
                ],
                conditions: [],
                actions: [
                    {
                        code: promoAction.code,
                        arguments: [
                            {
                                name: 'facetValueIds',
                                value: '["T_1"]',
                            },
                        ],
                    },
                ],
            },
        });
        promotionGuard.assertSuccess(createPromotion);
        expect(createPromotion.name).toBe('test promotion no description');
        expect(createPromotion.description).toBe('');
        expect(createPromotion.translations[0].description).toBe('');
    });

    it('createPromotion return error result with empty conditions and no couponCode', async () => {
        const { createPromotion } = await adminClient.query(createPromotionDocument, {
            input: {
                enabled: true,
                translations: [
                    {
                        languageCode: LanguageCode.en,
                        name: 'bad promotion',
                    },
                ],
                conditions: [],
                actions: [
                    {
                        code: promoAction.code,
                        arguments: [
                            {
                                name: 'facetValueIds',
                                value: '["T_1"]',
                            },
                        ],
                    },
                ],
            },
        });
        promotionGuard.assertErrorResult(createPromotion);

        expect(createPromotion.message).toBe(
            'A Promotion must have either at least one condition or a coupon code set',
        );
        expect(createPromotion.errorCode).toBe(ErrorCode.MISSING_CONDITIONS_ERROR);
    });

    it('updatePromotion', async () => {
        const { updatePromotion } = await adminClient.query(updatePromotionDocument, {
            input: {
                id: promotion.id,
                couponCode: 'TEST1235',
                startsAt: new Date('2019-05-30T22:00:00.000Z').toISOString(),
                endsAt: new Date('2019-06-01T22:00:00.000Z').toISOString(),
                conditions: [
                    {
                        code: promoCondition.code,
                        arguments: [{ name: 'arg', value: '90' }],
                    },
                    {
                        code: promoCondition2.code,
                        arguments: [{ name: 'arg', value: '10' }],
                    },
                ],
            },
        });
        updatePromotionGuard.assertSuccess(updatePromotion);

        expect(pick(updatePromotion, snapshotProps)).toMatchSnapshot();
    });

    // #4700 — updatePromotion should not double-decode ID args in actions
    it('updatePromotion with ID list args in actions', async () => {
        const configService = server.app.get(ConfigService);
        const decodeIdSpy = vi.spyOn(configService.entityOptions.entityIdStrategy, 'decodeId');

        const { updatePromotion } = await adminClient.query(updatePromotionDocument, {
            input: {
                id: promotion.id,
                actions: [
                    {
                        code: promoAction.code,
                        arguments: [{ name: 'facetValueIds', value: '["T_1"]' }],
                    },
                ],
            },
        });
        updatePromotionGuard.assertSuccess(updatePromotion);

        // Verify the action args were correctly round-tripped (decoded and re-encoded)
        const action = updatePromotion.actions.find(a => a.code === promoAction.code);
        expect(action).toBeDefined();
        const facetValueIdsArg = action!.args.find(a => a.name === 'facetValueIds');
        expect(facetValueIdsArg).toBeDefined();
        expect(facetValueIdsArg!.value).toBe('["T_1"]');

        // Verify decodeId was never called with a raw numeric string,
        // which would indicate double-decoding of ID args
        for (const call of decodeIdSpy.mock.calls) {
            const id = call[0];
            if (typeof id === 'string') {
                expect(id).toMatch(/^T_/);
            }
        }

        decodeIdSpy.mockRestore();
    });

    // A partial update must keep the priorityScore, which is derived from the conditions and actions
    it('updatePromotion without conditions or actions keeps the priorityScore', async () => {
        const getPriorityScore = async () => {
            const entity = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Promotion)
                .findOneByOrFail({ id: promotion.id.replace('T_', '') });
            return entity.priorityScore;
        };
        // Two conditions (priorityValue 1 each) and one action (priorityValue 10)
        expect(await getPriorityScore()).toBe(12);

        const { updatePromotion } = await adminClient.query(updatePromotionDocument, {
            input: { id: promotion.id, enabled: false },
        });
        updatePromotionGuard.assertSuccess(updatePromotion);
        expect(await getPriorityScore()).toBe(12);

        await adminClient.query(updatePromotionDocument, { input: { id: promotion.id, enabled: true } });
    });

    // A stored condition whose code is no longer configured (e.g. its plugin was removed) must not
    // stop a partial update such as disabling the promotion
    it('updatePromotion without conditions or actions works with an unregistered stored condition', async () => {
        const repository = server.app.get(TransactionalConnection).rawConnection.getRepository(Promotion);
        const promotionId = promotion.id.replace('T_', '');
        const stored = await repository.findOneByOrFail({ id: promotionId });
        const originalConditions = stored.conditions;
        await repository.update(promotionId, {
            conditions: [...originalConditions, { code: 'removed_condition', args: [] }],
        });
        try {
            const { updatePromotion } = await adminClient.query(
                gql`
                    mutation ($input: UpdatePromotionInput!) {
                        updatePromotion(input: $input) {
                            ... on Promotion {
                                id
                                enabled
                            }
                        }
                    }
                `,
                { input: { id: promotion.id, enabled: false } },
            );
            expect(updatePromotion).toEqual({ id: promotion.id, enabled: false });
            expect((await repository.findOneByOrFail({ id: promotionId })).priorityScore).toBe(12);
        } finally {
            await repository.update(promotionId, { conditions: originalConditions, enabled: true });
        }
    });

    it('updatePromotion return error result with empty conditions and no couponCode', async () => {
        const { updatePromotion } = await adminClient.query(updatePromotionDocument, {
            input: {
                id: promotion.id,
                couponCode: '',
                conditions: [],
            },
        });
        updatePromotionGuard.assertErrorResult(updatePromotion);

        expect(updatePromotion.message).toBe(
            'A Promotion must have either at least one condition or a coupon code set',
        );
        expect(updatePromotion.errorCode).toBe(ErrorCode.MISSING_CONDITIONS_ERROR);
    });

    it('promotion', async () => {
        const result = await adminClient.query(getPromotionDocument, {
            id: promotion.id,
        });

        promotionQueryGuard.assertSuccess(result.promotion);

        expect(result.promotion.name).toBe(promotion.name);
    });

    it('promotions', async () => {
        const result = await adminClient.query(getPromotionListDocument, {});

        expect(result.promotions.totalItems).toBe(2);
        expect(result.promotions.items[0].name).toBe('test promotion');
    });

    it('adjustmentOperations', async () => {
        const result = await adminClient.query(getAdjustmentOperationsDocument);

        expect(result.promotionActions).toMatchSnapshot();
        expect(result.promotionConditions).toMatchSnapshot();
    });

    describe('Stores', () => {
        const SECOND_STORE_TOKEN = 'SECOND_STORE_TOKEN';
        let secondStore: CreatedStore;
        beforeAll(async () => {
            secondStore = await createStore(adminClient, {
                code: 'second-store',
                token: SECOND_STORE_TOKEN,
                defaultLanguageCode: LanguageCode.en,
                pricesIncludeTax: true,
                currencyCode: CurrencyCode.EUR,
                defaultTaxZoneId: 'T_1',
                defaultShippingZoneId: 'T_2',
            });
        });

        // A Promotion belongs to the Store which owns it, and no other Store sees it
        it('does not list Promotions owned by another Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { promotions } = await adminClient.query(getPromotionListDocument);

            expect(promotions.totalItems).toBe(0);
            expect(promotions.items).toEqual([]);
        });

        it('does not return a Promotion owned by another Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { promotion: result } = await adminClient.query(getPromotionDocument, {
                id: promotion.id,
            });

            expect(result).toBeNull();
        });

        it('lists a Promotion created in a Store in that Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            const { createPromotion } = await adminClient.query(createPromotionDocument, {
                input: promotionInput('second store promotion', 'SECONDSTORE'),
            });
            promotionGuard.assertSuccess(createPromotion);

            const { promotions } = await adminClient.query(getPromotionListDocument);
            expect(promotions.items.map(pick(['id']))).toEqual([{ id: createPromotion.id }]);
        });

        it('cannot delete a Promotion owned by another Store', async () => {
            adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
            await expect(
                adminClient.query(deletePromotionDocument, {
                    id: promotion.id,
                }),
            ).rejects.toThrow(/No Promotion with the id .* could be found/);

            // Verify the Promotion still exists in its own Store
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { promotion: result } = await adminClient.query(getPromotionDocument, {
                id: promotion.id,
            });
            expect(result?.name).toBe('test promotion');
        });

        describe('cannot create a Promotion without permission in the Store', () => {
            const RESTRICTED_ADMIN_EMAIL = 'promotion-store-permission-test@e2e.com';
            const RESTRICTED_ADMIN_PASSWORD = 'test';

            beforeAll(async () => {
                // A role for another Store is assigned in a global context
                adminClient.setSalesChannelToken(null);
                await adminClient.asSuperAdmin();

                const { createRole } = await adminClient.query(createRoleDocument, {
                    input: {
                        code: 'promotion-store-permission-test-role',
                        description: '',
                        permissions: [Permission.CreatePromotion],
                    },
                });
                await adminClient.query(createAdministratorDocument, {
                    input: {
                        firstName: 'Restricted',
                        lastName: 'Admin',
                        emailAddress: RESTRICTED_ADMIN_EMAIL,
                        password: RESTRICTED_ADMIN_PASSWORD,
                        roleAssignments: [{ roleId: createRole.id, scope: storeScope(secondStore.storeId) }],
                    },
                });
                adminClient.setSalesChannelToken(SECOND_STORE_TOKEN);
                await adminClient.asUserWithCredentials(RESTRICTED_ADMIN_EMAIL, RESTRICTED_ADMIN_PASSWORD);
            });

            afterAll(async () => {
                await adminClient.asSuperAdmin();
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            });

            it('can create a Promotion in the Store it has permission on', async () => {
                // Positive control for the rejection below.
                const { createPromotion } = await adminClient.query(createPromotionDocument, {
                    input: promotionInput('restricted admin promotion', 'RESTRICTED'),
                });
                promotionGuard.assertSuccess(createPromotion);
            });

            it('cannot create a Promotion in a Store it has no permission on', async () => {
                // the restricted admin only has CreatePromotion in the second Store, not in the default Store
                adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
                await expect(
                    adminClient.query(createPromotionDocument, {
                        input: promotionInput('forbidden promotion', 'FORBIDDEN'),
                    }),
                ).rejects.toThrow(/not currently authorized/);
            });
        });
    });

    describe('deletion', () => {
        let allPromotions: PromotionListItem[];
        let promotionToDelete: PromotionListItem;

        beforeAll(async () => {
            adminClient.setSalesChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const result = await adminClient.query(getPromotionListDocument);
            allPromotions = result.promotions.items;
        });

        it('deletes a promotion', async () => {
            promotionToDelete = allPromotions[0];
            const result = await adminClient.query(deletePromotionDocument, {
                id: promotionToDelete.id,
            });

            expect(result.deletePromotion).toEqual({
                result: DeletionResult.DELETED,
            });
        });

        it('cannot get a deleted promotion', async () => {
            const result = await adminClient.query(getPromotionDocument, {
                id: promotionToDelete.id,
            });

            expect(result.promotion).toBe(null);
        });

        it('deleted promotion omitted from list', async () => {
            const result = await adminClient.query(getPromotionListDocument);

            expect(result.promotions.items.length).toBe(allPromotions.length - 1);
            expect(result.promotions.items.map(c => c.id).includes(promotionToDelete.id)).toBe(false);
        });

        it(
            'updatePromotion throws for deleted promotion',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(updatePromotionDocument, {
                        input: {
                            id: promotionToDelete.id,
                            enabled: false,
                        },
                    }),
                'No Promotion with the id "1" could be found',
            ),
        );
    });
});

function promotionInput(name: string, couponCode: string) {
    return {
        enabled: true,
        couponCode,
        translations: [{ languageCode: LanguageCode.en, name, description: '' }],
        conditions: [],
        actions: [{ code: 'promo_action', arguments: [{ name: 'facetValueIds', value: '["T_1"]' }] }],
    };
}

function generateTestCondition(code: string): PromotionCondition {
    return new PromotionCondition({
        code,
        description: [{ languageCode: LanguageCode.en, value: `description for ${code}` }],
        args: { arg: { type: 'int' } },
        check: () => true,
        priorityValue: 1,
    });
}

function generateTestAction(code: string): PromotionAction<any> {
    return new PromotionOrderAction({
        code,
        description: [{ languageCode: LanguageCode.en, value: `description for ${code}` }],
        args: { facetValueIds: { type: 'ID', list: true } },
        execute: () => {
            return 42;
        },
        priorityValue: 10,
    });
}
