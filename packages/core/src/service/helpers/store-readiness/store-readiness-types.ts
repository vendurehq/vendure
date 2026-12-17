import { CommandErrorDefinition } from '@vendure/common/lib/command';
import {
    StoreReadinessFinding,
    StoreReadinessFix,
    StoreReadinessSeverity,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { Market } from '../../../entity/market/market.entity';
import { Store } from '../../../entity/store/store.entity';
import { Zone } from '../../../entity/zone/zone.entity';

/**
 * The report, its findings and their fixes are the generated Admin API types, so the service, the
 * resolver and the MCP tool share one definition.
 */
export { StoreReadinessSeverity } from '@vendure/common/lib/generated-types';
export type {
    StoreReadinessFinding,
    StoreReadinessFix,
    StoreReadinessMissingPrices,
    StoreReadinessReport,
} from '@vendure/common/lib/generated-types';

/** What a check that runs once per Store receives. */
export interface StoreReadinessInput {
    /** A context for the Store being checked, in its default Market and default SalesChannel. */
    ctx: RequestContext;
    /** The Store of the caller's request, whose tool calls a fix makes. None in a global context without a Store. */
    callerStoreId: ID | undefined;
    /**
     * A new context for the Store. Core caches the active tax zone per context, so each sample order
     * is priced with a context of its own.
     */
    newContext: () => Promise<RequestContext>;
    /** The Store being checked. */
    store: Store;
    /** The ID of the Store being checked. */
    storeId: ID;
    /** The Markets of the Store, with their stock locations, default tax Zone and countries. */
    markets: Market[];
    /**
     * The default Market of the Store: the Market `store.defaultMarketId` names, else the first. It
     * holds the currency, the tax settings and the default Zones that the Store-wide checks read.
     * Undefined when the Store has no Market.
     */
    defaultMarket: Market | undefined;
    /** Every Zone, with its members, which the tax zone strategy chooses from. */
    allZones: Zone[];
    /** The Zones the Store ships to: every Zone with at least one enabled country, with its members. */
    shippingZones: Zone[];
}

/** The default Market of a Store, from the Store's Markets. */
export function pickDefaultMarket(
    store: Pick<Store, 'defaultMarketId'>,
    markets: Market[],
): Market | undefined {
    return (
        markets.find(market => idsAreEqual(market.id, store.defaultMarketId)) ??
        (markets.length ? markets[0] : undefined)
    );
}

/**
 * @description
 * The MCP admin tools that store readiness fixes name, without the `admin_` prefix that `vendure mcp`
 * adds. They are defined by the MCP plugin, so this list is the one place core names them.
 *
 * @docsCategory services
 * @docsPage StoreReadinessService
 * @since 4.0.0
 */
export const STORE_READINESS_FIX_TOOLS = [
    'set_active_store',
    'list_zones',
    'update_zone',
    'enable_countries',
    'create_tax_rate',
    'list_shipping_methods',
    'list_shipping_options',
    'create_shipping_method',
    'update_shipping_method',
    'list_payment_options',
    'create_payment_method',
    'create_stock_location',
] as const;

/** An MCP admin tool, as `vendure mcp` names it. Fix descriptions name tools with it too. */
export function adminToolName(tool: (typeof STORE_READINESS_FIX_TOOLS)[number]): string {
    return `admin_${tool}`;
}

/** The path of a fix that calls an MCP admin tool, as `vendure mcp` names it. */
export function adminToolPath(tool: (typeof STORE_READINESS_FIX_TOOLS)[number]): string[] {
    return [adminToolName(tool)];
}

/**
 * Fixes that create or list entities of a Store act on the caller's active Store. When the finding
 * is about another Store, the fixes start by switching to it.
 */
export function inStore(input: StoreReadinessInput, fixes: StoreReadinessFix[]): StoreReadinessFix[] {
    if (
        fixes.length === 0 ||
        (input.callerStoreId != null && idsAreEqual(input.callerStoreId, input.storeId))
    ) {
        return fixes;
    }
    return [
        {
            path: adminToolPath('set_active_store'),
            input: { id: input.storeId },
            description: `Switch to store "${input.store.code}", which this finding is about.`,
        },
        ...fixes,
    ];
}

/** Zone members are Regions. Only countries count as places an order can ship to. */
export function countryMembers(zone: Zone) {
    return zone.members.filter(member => member.type === 'country');
}

/** Where a finding points and how to follow it up, besides its code and message. */
export type FindingTarget = Pick<
    StoreReadinessFinding,
    'storeId' | 'zoneId' | 'countryCode' | 'taxCategoryId' | 'dashboardUrl' | 'missingPrices'
>;

/**
 * Builds a finding from a coded error definition. The code, the message and the fixes all come from
 * the definition, so they cannot drift apart.
 */
export function toFinding<Details>(
    definition: CommandErrorDefinition<Details>,
    severity: StoreReadinessSeverity,
    details: Details,
    target: FindingTarget = {},
): StoreReadinessFinding {
    return {
        code: definition.code,
        severity,
        message: definition.message(details),
        ...target,
        fixes: definition.fix?.(details) ?? [],
    };
}
