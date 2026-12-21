import { RequestContext, StoreReadinessFinding, StoreReadinessSeverity } from '@vendure/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { metadataFor } from '../spec-helpers';

import { adminToolProviders } from './index';
import { SET_ACTIVE_STORE_TOOL, STORE_READINESS_FIX_TOOLS, toToolFixes } from './store-readiness-fix-tools';
import { UpdateZoneTool } from './update-zone.tool';

function finding(overrides: Partial<StoreReadinessFinding>): StoreReadinessFinding {
    return {
        code: 'store.no-payment-method',
        severity: StoreReadinessSeverity.ERROR,
        message: 'Store "second" has no enabled payment method.',
        storeId: 2,
        fixes: [],
        ...overrides,
    };
}

function ctxInStore(storeId?: number) {
    return { store: storeId == null ? undefined : { id: storeId } } as unknown as RequestContext;
}

const paymentFixes = [
    { id: 'payment-method.list-handlers', input: {}, description: 'See the handlers.' },
    {
        id: 'payment-method.create',
        input: { code: 'second-payment', handler: { code: 'pay', args: {} } },
        description: 'Create a payment method.',
    },
];

describe('store readiness fix tools', () => {
    const adminToolNames = adminToolProviders.map(provider => metadataFor(provider).name);
    const tools = [...Object.values(STORE_READINESS_FIX_TOOLS).map(t => t.tool), SET_ACTIVE_STORE_TOOL];

    // The fix ids come from core's checks, and this map turns them into tool calls. This fails
    // when one of the tools is renamed or removed here.
    it.each(tools)('%s is a registered admin tool', name => {
        expect(adminToolNames).toContain(name);
    });

    it('maps a fix id to its tool, and wraps the input as the tool takes it', () => {
        const report = toToolFixes(ctxInStore(2), {
            ready: false,
            findings: [finding({ fixes: paymentFixes })],
        });
        expect(report.findings[0].fixes).toEqual([
            {
                id: 'payment-method.list-handlers',
                path: ['admin_list_payment_options'],
                input: {},
                description: 'See the handlers.',
            },
            {
                id: 'payment-method.create',
                path: ['admin_create_payment_method'],
                input: { input: { code: 'second-payment', handler: { code: 'pay', args: {} } } },
                description: 'Create a payment method.',
            },
        ]);
    });

    // The tool replaces the members with a list under `input`, so the agent needs that object
    it('gives update_zone the Zone and an empty input, which its schema accepts', () => {
        const report = toToolFixes(ctxInStore(2), {
            ready: false,
            findings: [
                finding({
                    code: 'store.zone.no-enabled-country',
                    fixes: [
                        { id: 'zone.update-members', input: { id: 'z1' }, description: 'Add countries.' },
                    ],
                }),
            ],
        });
        const [zoneFix] = report.findings[0].fixes;
        expect(zoneFix).toMatchObject({ path: ['admin_update_zone'], input: { id: 'z1', input: {} } });
        const schema = metadataFor(UpdateZoneTool).inputSchema as unknown as z.ZodType;
        expect(schema.safeParse(zoneFix.input).success).toBe(true);
    });

    it("starts the fixes for another Store's finding by switching to it", () => {
        for (const ctx of [ctxInStore(1), ctxInStore()]) {
            const [mapped] = toToolFixes(ctx, {
                ready: false,
                findings: [finding({ fixes: paymentFixes })],
            }).findings;
            expect(mapped.fixes.map(fix => fix.path?.[0])).toEqual([
                'admin_set_active_store',
                'admin_list_payment_options',
                'admin_create_payment_method',
            ]);
            expect(mapped.fixes[0].input).toEqual({ id: 2 });
        }
    });

    it('does not switch for fixes of setup that is not in the active Store', () => {
        const [mapped] = toToolFixes(ctxInStore(1), {
            ready: false,
            findings: [
                finding({
                    code: 'store.tax.no-rate',
                    fixes: [{ id: 'tax-rate.create', input: { name: 'x' }, description: 'Add a rate.' }],
                }),
            ],
        }).findings;
        expect(mapped.fixes).toEqual([
            {
                id: 'tax-rate.create',
                path: ['admin_create_tax_rate'],
                input: { input: { name: 'x' } },
                description: 'Add a rate.',
            },
        ]);
    });

    it('passes a fix it has no tool for on without a path', () => {
        const fix = { id: 'acme.logo.upload', input: { a: 1 }, description: 'Upload a logo.' };
        const [mapped] = toToolFixes(ctxInStore(2), {
            ready: true,
            findings: [finding({ fixes: [fix] })],
        }).findings;
        expect(mapped.fixes).toEqual([fix]);
    });
});
