import { CommandErrorDefinition } from '@vendure/common/lib/command';
import {
    CurrencyCode,
    LanguageCode,
    StoreReadinessFinding,
    StoreReadinessFix,
    StoreReadinessSeverity,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { Market } from '../../../entity/market/market.entity';
import { Zone } from '../../../entity/zone/zone.entity';

/**
 * The Store and its default Market / SalesChannel settings checked by store readiness checks.
 */
export interface StoreReadinessTarget {
    id: ID;
    code: string;
    token: string;
    defaultLanguageCode: LanguageCode;
    defaultCurrencyCode: CurrencyCode;
    pricesIncludeTax: boolean;
    taxCountryCode?: string | null;
    defaultTaxZone?: Zone | null;
    defaultShippingZone?: Zone | null;
}

/**
 * The report, its findings and their fixes are the generated Admin API types, so the service, the
 * resolver and the MCP tool share one definition.
 */
export { StoreReadinessSeverity } from '@vendure/common/lib/generated-types';
export type {
    StoreReadinessFinding,
    StoreReadinessFix,
    StoreReadinessReport,
} from '@vendure/common/lib/generated-types';

/** What a check that runs once per Channel receives. */
export interface ChannelReadinessInput {
    /** A context for the Channel being checked. */
    ctx: RequestContext;
    /** The Store of the caller's request, whose tool calls a fix makes. */
    callerStoreId?: ID;
    /**
     * A new context for the Channel. Core caches the active tax zone per context, so each sample order
     * is priced with a context of its own.
     */
    newContext: () => Promise<RequestContext>;
    /** The Store, with its default Market's zones and default SalesChannel token. */
    channel: StoreReadinessTarget;
    /** The Markets of the Channel's Store, with their stock locations, default tax Zone and countries. */
    markets: Market[];
    /** The Market which mirrors the Channel, so the Channel checks cover its tax settings. */
    defaultMarketId?: ID | null;
    /** Every Zone, with its members, which the tax zone strategy chooses from. */
    allZones: Zone[];
    /** The Zones the Channel ships to: every Zone with at least one enabled country, with its members. */
    shippingZones: Zone[];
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
    'update_store',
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
 * Fixes that create or list entities of a Channel act on the caller's active Channel. When the
 * finding is about another Channel, the fixes start by switching to it.
 */
export function inChannel(input: ChannelReadinessInput, fixes: StoreReadinessFix[]): StoreReadinessFix[] {
    if (
        fixes.length === 0 ||
        (input.callerStoreId != null && idsAreEqual(input.callerStoreId, input.channel.id))
    ) {
        return fixes;
    }
    return [
        {
            path: adminToolPath('set_active_store'),
            input: { id: input.channel.id },
            description: `Switch to store "${input.channel.code}", which this finding is about.`,
        },
        ...fixes,
    ];
}

/** The Markets whose tax settings the Channel checks don't cover. */
export function additionalMarkets({ markets, defaultMarketId }: ChannelReadinessInput): Market[] {
    return markets.filter(market => defaultMarketId == null || !idsAreEqual(market.id, defaultMarketId));
}

/** Zone members are Regions. Only countries count as places an order can ship to. */
export function countryMembers(zone: Zone) {
    return zone.members.filter(member => member.type === 'country');
}

/** Where a finding points and how to follow it up, besides its code and message. */
export type FindingTarget = Pick<
    StoreReadinessFinding,
    'channelId' | 'zoneId' | 'countryCode' | 'taxCategoryId' | 'dashboardUrl'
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
