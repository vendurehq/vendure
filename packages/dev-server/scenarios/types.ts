import { INestApplicationContext } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import { RequestContext, SeedAnswers, SeedPack, User, VendureConfig } from '@vendure/core';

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

/**
 * What the dev server prints after it seeded a scenario. The `seed` of the scenario returns it.
 */
export interface ScenarioReport {
    stores: ScenarioStoreSummary[];
    credentials: ScenarioCredential[];
    highlights: string[];
    shopHeadersExample?: Record<string, string>;
    /**
     * Highlights that need the committed data and the settled search index, such as a readiness
     * check. They are added to `highlights` once the pack is seeded.
     */
    afterCommitHighlights?: (app: INestApplicationContext, ctx: RequestContext) => Promise<string[]>;
}

/** A dev scenario: a seed pack without answers, whose `seed` returns a report. */
export type ScenarioPack = SeedPack<SeedAnswers, ScenarioReport>;

/**
 * The helpers a scenario pack's `seed` works with. Every context it creates belongs to the
 * transaction of the pack, so a failed scenario leaves nothing behind.
 */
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

/**
 * Adds the plugins, strategies and custom fields a scenario pack needs to the dev config. A
 * seed pack cannot carry configuration, so the dev server applies it when `VENDURE_SCENARIO`
 * names the pack.
 */
export type ScenarioConfigCustomizer = (config: VendureConfig) => VendureConfig;
