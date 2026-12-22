/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import {
    DefaultListingApprovalStrategy,
    EventBus,
    Listing,
    ListingApprovalInput,
    ListingApprovalStrategy,
    ListingEvent,
    ListingStatus,
    mergeConfig,
    RequestContext,
    TransactionalConnection,
} from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { IsNull } from 'typeorm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { graphql } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createProductDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
import {
    createListingDocument,
    createSellerDocument,
    MarketplaceFixture,
    setListingStatusDocument,
    setUpMarketplace,
} from './utils/marketplace-fixture';
import { sellerScope } from './utils/role-scope';

const NOT_AUTHORIZED = 'You are not currently authorized to perform this action';

// A Seller's variant has no catalog price outside a Store, so only its id is read
const createVariantDocument = graphql(`
    mutation ListingApprovalCreateVariant($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            id
        }
    }
`);

const sellerListingsDocument = graphql(`
    query ListingApprovalSellerListings {
        listings {
            items {
                id
                storeId
                status
            }
        }
    }
`);

const deleteListingDocument = graphql(`
    mutation ListingApprovalDeleteListing($id: ID!) {
        deleteListing(id: $id) {
            result
            message
        }
    }
`);

/** Approves the Listings of the Sellers whose name starts with "Trusted", as the default otherwise. */
class TrustedSellerListingApprovalStrategy implements ListingApprovalStrategy {
    private readonly defaultStrategy = new DefaultListingApprovalStrategy();

    getInitialStatus(ctx: RequestContext, input: ListingApprovalInput) {
        return input.seller.name.startsWith('Trusted')
            ? ListingStatus.LISTED
            : this.defaultStrategy.getInitialStatus();
    }
}

// The ListingApprovalStrategy decides the status of a Seller's new Listing. Approving a Listing
// later still needs ApproveListing in its Store.
describe('ListingApprovalStrategy', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            catalogOptions: { listingApprovalStrategy: new TrustedSellerListingApprovalStrategy() },
        }),
    );
    const events: ListingEvent[] = [];
    let m: MarketplaceFixture;
    let trustedSellerId: string;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        server.app
            .get(EventBus)
            .ofType(ListingEvent)
            .subscribe(event => events.push(event));
        await adminClient.asSuperAdmin();
        m = await setUpMarketplace(adminClient);
        // Sellers, Roles and Listings are made in a global context
        adminClient.setSalesChannelToken(null);
        trustedSellerId = (
            await adminClient.query(createSellerDocument, { input: { name: 'Trusted Tools' } })
        ).createSeller.id;
        // Seller admins which may create their Seller's Listings, but not approve them
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'seller-listings',
                description: 'Creates Listings',
                permissions: [Permission.CreateListing, Permission.UpdateListing, Permission.ReadCatalog],
            },
        });
        for (const [email, sellerId] of [
            ['trusted-admin@test.com', trustedSellerId],
            ['acme-admin@test.com', m.acme.id],
        ]) {
            await adminClient.query(createAdministratorDocument, {
                input: {
                    firstName: 'Seller',
                    lastName: 'Admin',
                    emailAddress: email,
                    password: 'test',
                    roleAssignments: [{ roleId: createRole.id, scope: sellerScope(sellerId) }],
                },
            });
        }
    }, TEST_SETUP_TIMEOUT_MS);

    afterEach(async () => {
        adminClient.setSellerHeader(undefined);
        adminClient.setSalesChannelToken(null);
        await adminClient.asSuperAdmin();
    });

    afterAll(async () => {
        await server.destroy();
    });

    // The events are published after the mutation's transaction commits.
    async function eventsOf(sellerId: string, count: number) {
        const matching = () => events.filter(e => String(e.seller?.id) === sellerId.replace('T_', ''));
        const deadline = Date.now() + 5000;
        while (matching().length < count && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        return matching().map(e => e.status);
    }

    it('creates the Listing of another Seller PENDING, as the default strategy does', async () => {
        const { createListing } = await adminClient.query(createListingDocument, {
            input: { productVariantId: m.kettle.variantId, storeId: m.outlet.id, sellerId: m.acme.id },
        });
        expect(createListing.status).toBe(ListingStatus.PENDING);
    });

    it('creates the Listing of a trusted Seller LISTED', async () => {
        const { createListing } = await adminClient.query(createListingDocument, {
            input: { productVariantId: m.kettle.variantId, storeId: m.outlet.id, sellerId: trustedSellerId },
        });
        expect(createListing.status).toBe(ListingStatus.LISTED);
        expect(await eventsOf(trustedSellerId, 1)).toEqual([{ before: null, after: ListingStatus.LISTED }]);
        const [event] = events.filter(e => String(e.seller?.id) === trustedSellerId.replace('T_', ''));
        expect(event.type).toBe('created');
        expect(String(event.entity.id)).toBe(createListing.id.replace('T_', ''));
    });

    it("approves a trusted Seller's own Listing, which its admin could not approve by hand", async () => {
        await adminClient.asUserWithCredentials('trusted-admin@test.com', 'test');
        adminClient.setSalesChannelToken(null);
        const { createListing } = await adminClient.query(createListingDocument, {
            input: {
                productVariantId: m.kettle.variantId,
                storeId: m.megaMart.id,
                sellerId: trustedSellerId,
            },
        });
        expect(createListing.status).toBe(ListingStatus.LISTED);
    });

    // A Listing which the strategy creates LISTED still fails the slug check of an approval by hand
    it("refuses a trusted Seller's Listing whose Product slug is taken in the Store", async () => {
        adminClient.setSalesChannelToken(null);
        adminClient.setSellerHeader(trustedSellerId);
        const { createProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Teapot', slug: 'teapot', description: '' },
                ],
            },
        });
        const { createProductVariants } = await adminClient.query(createVariantDocument, {
            input: [
                {
                    productId: createProduct.id,
                    sku: 'TRUSTED-KETTLE',
                    translations: [{ languageCode: LanguageCode.en, name: 'Trusted kettle' }],
                },
            ],
        });
        expect(createProductVariants).toHaveLength(1);
        const variantId = createProductVariants[0]!.id;
        // MegaMart then takes the slug for a Product of its own
        adminClient.setSellerHeader(undefined);
        adminClient.setSalesChannelToken(m.megaMart.token);
        const { createProduct: storeProduct } = await adminClient.query(createProductDocument, {
            input: {
                translations: [
                    { languageCode: LanguageCode.en, name: 'Teapot', slug: 'teapot', description: '' },
                ],
            },
        });
        expect(storeProduct.slug).toBe('teapot');
        adminClient.setSalesChannelToken(null);
        adminClient.setSellerHeader(trustedSellerId);
        await expect(
            adminClient.query(createListingDocument, {
                input: { productVariantId: variantId, storeId: m.megaMart.id, sellerId: trustedSellerId },
            }),
        ).rejects.toThrow('The target Store already uses these slugs: teapot');
        const { listings } = await adminClient.query(sellerListingsDocument, {});
        expect(listings.items.map(l => l.storeId).sort()).toEqual([m.megaMart.id, m.outlet.id].sort());
    });

    it("leaves another Seller's Listing PENDING, and its admin can't approve it without ApproveListing", async () => {
        await adminClient.asUserWithCredentials('acme-admin@test.com', 'test');
        adminClient.setSalesChannelToken(null);
        const { listings } = await adminClient.query(sellerListingsDocument, {});
        const pending = listings.items.filter(l => l.status === ListingStatus.PENDING);
        expect(pending.map(l => l.storeId)).toEqual([m.outlet.id]);
        await expect(
            adminClient.query(setListingStatusDocument, {
                id: pending[0].id,
                status: ListingStatus.LISTED,
            }),
        ).rejects.toThrow(NOT_AUTHORIZED);
    });

    it("needs DeleteListing to delete a Seller's own Listing", async () => {
        await adminClient.asUserWithCredentials('acme-admin@test.com', 'test');
        adminClient.setSalesChannelToken(null);
        const { listings } = await adminClient.query(sellerListingsDocument, {});
        await expect(adminClient.query(deleteListingDocument, { id: listings.items[0].id })).rejects.toThrow(
            NOT_AUTHORIZED,
        );
    });

    it("deletes a Seller's Listing, and fires a deleted ListingEvent", async () => {
        const { listings } = await adminClient.query(sellerListingsDocument, {});
        const outletListing = listings.items.find(
            l => l.storeId === m.outlet.id && l.status === ListingStatus.LISTED,
        );
        if (!outletListing) {
            throw new Error('The trusted Seller has no Listing in the Outlet');
        }
        const before = events.length;
        const { deleteListing } = await adminClient.query(deleteListingDocument, { id: outletListing.id });
        expect(deleteListing.result).toBe(DeletionResult.DELETED);
        const { listings: after } = await adminClient.query(sellerListingsDocument, {});
        expect(after.items.map(l => l.id)).not.toContain(outletListing.id);
        const deadline = Date.now() + 5000;
        while (events.length === before && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        const event = events[events.length - 1];
        expect(event.type).toBe('deleted');
        expect(event.status).toEqual({ before: ListingStatus.LISTED, after: null });
        expect(String(event.entity.id)).toBe(outletListing.id.replace('T_', ''));
        expect(String(event.input as ID)).toBe(outletListing.id.replace('T_', ''));
    });

    it("refuses the shop's own Listing", async () => {
        const shopListing = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Listing)
            .findOneByOrFail({ sellerId: IsNull() });
        const { deleteListing } = await adminClient.query(deleteListingDocument, {
            id: `T_${shopListing.id}`,
        });
        expect(deleteListing).toEqual({
            result: DeletionResult.NOT_DELETED,
            message: "The shop's own Listing cannot be deleted. Set it with setProductVariantsStoreListing",
        });
        expect(
            await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(Listing)
                .existsBy({ id: shopListing.id }),
        ).toBe(true);
    });
});
