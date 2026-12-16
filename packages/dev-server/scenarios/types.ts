import { INestApplicationContext } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { RequestContext, User, VendureConfig } from '@vendure/core';

export interface ScenarioCredential {
    role: string;
    email: string;
    password: string;
    scope: string;
}

export interface ScenarioStoreSummary {
    id: ID;
    code: string;
    poolCode: string;
    globalCatalog: string;
    markets: Array<{ code: string; currencyCode: string; pricesIncludeTax: boolean }>;
    salesChannels: Array<{ code: string; token: string; allowedMarkets: string[] }>;
}

export interface ScenarioReport {
    stores: ScenarioStoreSummary[];
    credentials: ScenarioCredential[];
    highlights: string[];
    shopHeadersExample?: Record<string, string>;
}

export interface ScenarioContext {
    app: INestApplicationContext;
    superAdminUser: User;
    /** Global admin RequestContext acting as superadmin */
    globalCtx: RequestContext;
    /** Helper to create an admin RequestContext scoped to a Store, Market, or Seller */
    createAdminCtx: (options?: {
        storeId?: ID;
        marketCode?: string;
        isGlobal?: boolean;
    }) => Promise<RequestContext>;
}

export interface DevScenario {
    id: string;
    title: string;
    description: string;
    /** Optional note on plugins/strategies enabled via customizeConfig */
    configNote?: string;
    /** Optional config customizer applied on top of base devConfig */
    customizeConfig?: (config: VendureConfig) => VendureConfig;
    /** Set when `seed()` already runs `reindexAndSettleSearch`, skipping the post-seed reindex */
    settlesSearchInSeed?: boolean;
    seed: (ctx: ScenarioContext) => Promise<ScenarioReport>;
}
