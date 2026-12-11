import { Permission } from '@vendure/common/lib/generated-types';
import {
    DefaultListingApprovalStrategy,
    EventBus,
    ListingApprovalInput,
    ListingApprovalStrategy,
    ListingEvent,
    ListingStatus,
    mergeConfig,
    RequestContext,
} from '@vendure/core';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';

import { graphql } from './graphql/graphql-admin';
import { createAdministratorDocument, createRoleDocument } from './graphql/shared-definitions';
import {
    createListingDocument,
    createSellerDocument,
    MarketplaceFixture,
    setListingStatusDocument,
    setUpMarketplace,
} from './utils/marketplace-fixture';
import { sellerScope } from './utils/role-scope';

const NOT_AUTHORIZED = 'You are not currently authorized to perform this action';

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

/** Approves the Listings of the Sellers whose name starts with "Trusted", as the default otherwise. */
class TrustedSellerListingApprovalStrategy implements ListingApprovalStrategy {
    private readonly defaultStrategy = new DefaultListingApprovalStrategy();

    getInitialStatus(ctx: RequestContext, input: ListingApprovalInput) {
        return input.seller.name.startsWith('Trusted')
            ? ListingStatus.APPROVED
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
        trustedSellerId = (
            await adminClient.query(createSellerDocument, { input: { name: 'Trusted Tools' } })
        ).createSeller.id;
        // Seller admins which may create their Seller's Listings, but not approve them
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'seller-listings',
                description: 'Creates Listings',
                permissions: [Permission.UpdateListing, Permission.ReadCatalog],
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
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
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

    it('creates the Listing of a trusted Seller APPROVED', async () => {
        const { createListing } = await adminClient.query(createListingDocument, {
            input: { productVariantId: m.kettle.variantId, storeId: m.outlet.id, sellerId: trustedSellerId },
        });
        expect(createListing.status).toBe(ListingStatus.APPROVED);
        expect(await eventsOf(trustedSellerId, 1)).toEqual([{ before: null, after: ListingStatus.APPROVED }]);
    });

    it("approves a trusted Seller's own Listing, which its admin could not approve by hand", async () => {
        await adminClient.asUserWithCredentials('trusted-admin@test.com', 'test');
        adminClient.setChannelToken(null);
        const { createListing } = await adminClient.query(createListingDocument, {
            input: {
                productVariantId: m.kettle.variantId,
                storeId: m.megaMart.id,
                sellerId: trustedSellerId,
            },
        });
        expect(createListing.status).toBe(ListingStatus.APPROVED);
    });

    it("leaves another Seller's Listing PENDING, and its admin can't approve it without ApproveListing", async () => {
        await adminClient.asUserWithCredentials('acme-admin@test.com', 'test');
        adminClient.setChannelToken(null);
        const { listings } = await adminClient.query(sellerListingsDocument, {});
        const pending = listings.items.filter(l => l.status === ListingStatus.PENDING);
        expect(pending.map(l => l.storeId)).toEqual([m.outlet.id]);
        await expect(
            adminClient.query(setListingStatusDocument, {
                id: pending[0].id,
                status: ListingStatus.APPROVED,
            }),
        ).rejects.toThrow(NOT_AUTHORIZED);
    });
});
