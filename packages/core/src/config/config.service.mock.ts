/* eslint-disable @typescript-eslint/no-empty-object-type */
import { Mock, vi } from 'vitest';

import { MockClass } from '../testing/testing-types';

import { ConfigService } from './config.service';
import { EntityIdStrategy } from './entity/entity-id-strategy';
import { DefaultOrderLineDiscountDistributionStrategy } from './order/default-order-line-discount-distribution-strategy';
import { OrderOptions } from './vendure-config';

export class MockConfigService implements MockClass<ConfigService> {
    // The mock does not set these. They are declared so that the class satisfies `MockClass<ConfigService>`.
    declare schedulerOptions: ConfigService['schedulerOptions'];
    declare settingsStoreFields: ConfigService['settingsStoreFields'];
    apiOptions = {
        channelTokenKey: 'vendure-token',
        salesChannelTokenKey: 'vendure-sales-channel-token',
        storeHeaderKey: 'vendure-store',
        sellerHeaderKey: 'vendure-seller',
        adminApiPath: 'admin-api',
        shopApiPath: 'shop-api',
        port: 3000,
        cors: false,
        middleware: [],
        apolloServerPlugins: [],
    };
    authOptions: {};
    defaultSalesChannelToken: 'channel-token';
    defaultLanguageCode: Mock<any>;
    roundingStrategy: {};
    entityOptions = { entityIdStrategy: new MockIdStrategy() };
    assetOptions = {
        assetNamingStrategy: {} as any,
        assetStorageStrategy: {} as any,
        assetPreviewStrategy: {} as any,
    };
    catalogOptions: {};
    uploadMaxFileSize = 1024;
    dbConnectionOptions = {};
    shippingOptions = {};
    promotionOptions = {
        promotionConditions: [],
        promotionActions: [],
    };
    paymentOptions: {};
    taxOptions: {};
    emailOptions: {};
    importExportOptions: {};
    orderOptions: Partial<OrderOptions> = {
        orderLineDiscountDistributionStrategy: new DefaultOrderLineDiscountDistributionStrategy(),
    };
    customFields = {};

    plugins = [];
    logger = {} as any;
    jobQueueOptions = {};
    systemOptions = {};
}

export const ENCODED = 'encoded';
export const DECODED = 'decoded';

export class MockIdStrategy implements EntityIdStrategy<'increment'> {
    readonly primaryKeyType = 'increment';
    encodeId = vi.fn().mockReturnValue(ENCODED);
    decodeId = vi.fn().mockReturnValue(DECODED);
}
