import { ID } from '@vendure/common/lib/shared-types';
import { idsAreEqual, RequestContext, StoreReadinessFinding, StoreReadinessReport } from '@vendure/core';

/**
 * The prefix that `vendure mcp` adds to the tools of this server's admin toolset. A fix names a tool
 * with it, as the Developer MCP lists it: an agent on this server calls the tool without it.
 */
export const DEVELOPER_MCP_ADMIN_PREFIX = 'admin_';

interface FixTool {
    /** The admin tool that makes the change. */
    tool: string;
    /** The tool's input, from the input of the fix. */
    toInput: (input: Record<string, unknown>) => Record<string, unknown>;
    /** Whether the tool acts in the caller's active Store. */
    inActiveStore?: boolean;
}

const asIs = (input: Record<string, unknown>) => input;
const asMutationInput = (input: Record<string, unknown>) => ({ input });
/**
 * The fix names the Zone only: the agent adds the member countries, which the description names,
 * to the tool's `input`. An empty `input` changes nothing if the tool is called as it is.
 */
const asZoneUpdate = ({ id }: Record<string, unknown>) => ({ id, input: {} });

/**
 * The admin tools that make the changes of the core store readiness checks, by the id of the fix.
 * A fix with another id, such as one of a plugin's check, is passed on without a tool.
 */
export const STORE_READINESS_FIX_TOOLS: Readonly<Record<string, FixTool>> = {
    'payment-method.list-handlers': { tool: 'list_payment_options', toInput: asIs, inActiveStore: true },
    'payment-method.create': {
        tool: 'create_payment_method',
        toInput: asMutationInput,
        inActiveStore: true,
    },
    'shipping-method.list-options': { tool: 'list_shipping_options', toInput: asIs, inActiveStore: true },
    'shipping-method.list': { tool: 'list_shipping_methods', toInput: asIs, inActiveStore: true },
    'stock-location.create': {
        tool: 'create_stock_location',
        toInput: asMutationInput,
        inActiveStore: true,
    },
    'tax-rate.create': { tool: 'create_tax_rate', toInput: asMutationInput },
    'country.enable': { tool: 'enable_countries', toInput: asIs },
    'zone.update-members': { tool: 'update_zone', toInput: asZoneUpdate },
};

/** The tool that switches the active Store, which a fix in another Store calls first. */
export const SET_ACTIVE_STORE_TOOL = 'set_active_store';

/** A fix of a finding, as `check_store` returns it. */
export interface CheckStoreFix {
    /** The id of the change, as the store readiness check names it. */
    id: string;
    /**
     * The admin tool to call, as `vendure mcp` names it, with the `admin_` prefix. Missing for a fix
     * with no tool on this server.
     */
    path?: string[];
    input: unknown;
    description: string;
}

export type CheckStoreFinding = Omit<StoreReadinessFinding, 'fixes'> & { fixes: CheckStoreFix[] };

/**
 * Maps the fixes of a report to admin tool calls. The tools of Store-owned setup act in the
 * caller's active Store, so the fixes of a finding about another Store start by switching to it.
 */
export function toToolFixes(
    ctx: RequestContext,
    report: StoreReadinessReport,
): { ready: boolean; findings: CheckStoreFinding[] } {
    return {
        ready: report.ready,
        findings: report.findings.map(finding => ({
            ...finding,
            fixes: toolFixes(ctx.store?.id, finding),
        })),
    };
}

function toolFixes(activeStoreId: ID | undefined, finding: StoreReadinessFinding): CheckStoreFix[] {
    const fixes: CheckStoreFix[] = finding.fixes.map(fix => {
        const tool = STORE_READINESS_FIX_TOOLS[fix.id];
        if (!tool) {
            return { id: fix.id, input: fix.input, description: fix.description };
        }
        return {
            id: fix.id,
            path: [`${DEVELOPER_MCP_ADMIN_PREFIX}${tool.tool}`],
            input: tool.toInput((fix.input ?? {}) as Record<string, unknown>),
            description: fix.description,
        };
    });
    const storeId = finding.storeId;
    const needsSwitch =
        storeId != null &&
        finding.fixes.some(fix => STORE_READINESS_FIX_TOOLS[fix.id]?.inActiveStore) &&
        (activeStoreId == null || !idsAreEqual(activeStoreId, storeId));
    if (!needsSwitch) {
        return fixes;
    }
    return [
        {
            id: 'store.set-active',
            path: [`${DEVELOPER_MCP_ADMIN_PREFIX}${SET_ACTIVE_STORE_TOOL}`],
            input: { id: storeId },
            description: 'Switch to the store which this finding is about.',
        },
        ...fixes,
    ];
}
