import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
    ActiveOrderService,
    AssetService,
    BuyerVisibilityService,
    ChannelAssignmentService,
    ChannelEnabledChecker,
    CollectionService,
    ConfigArgService,
    ConfigService,
    CountryService,
    CustomerGroupService,
    CustomerImpersonationService,
    CustomerService,
    EventBus,
    FulfillmentService,
    HistoryService,
    ListQueryBuilder,
    OrderService,
    PaymentMethodService,
    ProductOptionGroupService,
    ProductService,
    ProductVariantService,
    RequestContextService,
    RoleService,
    SessionService,
    SettingsStoreService,
    ShippingMethodService,
    StockLevelService,
    StockLocationService,
    StockReservationService,
    StoreReadinessService,
    StoreService,
    TaxCategoryService,
    TaxRateService,
    TransactionalConnection,
    TranslatorService,
    ZoneService,
} from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { MCP_PLUGIN_OPTIONS } from '../../constants';
import { McpToolCallLogService } from '../../logging/mcp-tool-call-log.service';
import { McpRateLimiterService } from '../../rate-limit/mcp-rate-limiter.service';
import { McpConsentService } from '../../registry/mcp-consent.service';
import { McpToolRegistryService } from '../../registry/mcp-tool-registry.service';
import { McpToolSchemaService } from '../../registry/mcp-tool-schema.service';
import { resolveMcpPluginOptions } from '../../resolve-options';
import { McpShopSessionService } from '../../shop-session/mcp-shop-session.service';

import { McpActiveOrderService } from './active-order.service';
import { adminToolProviders } from './admin';
import { McpCatalogQueryService } from './catalog-query.service';
import { McpCustomFieldInputService } from './custom-field-input.service';
import { mcpBuiltInToolProviders } from './providers';
import { McpToolSerializerService } from './serializer.service';
import { shopToolProviders } from './shop';
import { metadataFor } from './spec-helpers';

const shopToolNames = shopToolProviders
    .map(provider => metadataFor(provider).name)
    .sort((a, b) => a.localeCompare(b));

const adminToolNames = adminToolProviders
    .map(provider => metadataFor(provider).name)
    .sort((a, b) => a.localeCompare(b));

describe('built-in registry discovery', () => {
    async function bootRegistry() {
        const moduleRef = await Test.createTestingModule({
            imports: [DiscoveryModule],
            providers: [
                ...mcpBuiltInToolProviders,
                McpToolRegistryService,
                McpToolSchemaService,
                McpConsentService,
                McpActiveOrderService,
                McpToolSerializerService,
                McpCatalogQueryService,
                McpCustomFieldInputService,
                { provide: ActiveOrderService, useValue: {} },
                { provide: AssetService, useValue: {} },
                { provide: BuyerVisibilityService, useValue: {} },
                { provide: StoreService, useValue: {} },
                { provide: ChannelEnabledChecker, useValue: {} },
                { provide: ChannelAssignmentService, useValue: {} },
                { provide: CollectionService, useValue: {} },
                { provide: ConfigService, useValue: { authOptions: { customPermissions: [] } } },
                { provide: CustomerGroupService, useValue: {} },
                { provide: CustomerImpersonationService, useValue: {} },
                { provide: CustomerService, useValue: {} },
                { provide: EventBus, useValue: {} },
                { provide: FulfillmentService, useValue: {} },
                { provide: HistoryService, useValue: {} },
                { provide: ListQueryBuilder, useValue: {} },
                { provide: OrderService, useValue: {} },
                { provide: ProductOptionGroupService, useValue: {} },
                { provide: ProductService, useValue: {} },
                { provide: ProductVariantService, useValue: {} },
                { provide: RequestContextService, useValue: {} },
                { provide: SessionService, useValue: {} },
                { provide: McpShopSessionService, useValue: {} },
                { provide: SettingsStoreService, useValue: { get: vi.fn(), set: vi.fn() } },
                { provide: StockLevelService, useValue: {} },
                { provide: StockLocationService, useValue: {} },
                { provide: StockReservationService, useValue: {} },
                { provide: TransactionalConnection, useValue: {} },
                { provide: TranslatorService, useValue: {} },
                { provide: McpRateLimiterService, useValue: {} },
                { provide: McpToolCallLogService, useValue: {} },
                { provide: MCP_PLUGIN_OPTIONS, useValue: resolveMcpPluginOptions({}) },
                { provide: ConfigArgService, useValue: {} },
                { provide: CountryService, useValue: {} },
                { provide: PaymentMethodService, useValue: {} },
                { provide: RoleService, useValue: {} },
                { provide: ShippingMethodService, useValue: {} },
                { provide: TaxCategoryService, useValue: {} },
                { provide: TaxRateService, useValue: {} },
                { provide: ZoneService, useValue: {} },
                { provide: StoreReadinessService, useValue: {} },
            ],
        }).compile();
        await moduleRef.init();
        return moduleRef;
    }

    it('bootstraps Nest providers and discovers exactly the declared shop tools', async () => {
        const moduleRef = await bootRegistry();
        try {
            const registry = moduleRef.get(McpToolRegistryService);
            const snapshot = registry.getRegistrySnapshot();
            expect(
                snapshot
                    .filter(tool => tool.toolset === 'shop')
                    .map(tool => tool.name)
                    .sort(),
            ).toEqual(shopToolNames);
            expect(
                snapshot
                    .filter(tool => tool.toolset === 'admin')
                    .map(tool => tool.name)
                    .sort(),
            ).toEqual(adminToolNames.slice().sort());
        } finally {
            await moduleRef.close();
        }
    });
});
