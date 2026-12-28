import { log } from '@clack/prompts';
import type { StoreMergePreview } from '@vendure/core';

const section = (title: string, lines: string[], empty = '  none') => [
    title,
    ...(lines.length ? lines : [empty]),
];

const renamed = (movedAs?: string) => (movedAs ? `, as ${movedAs}` : '');

/** The preview as lists, one item per line, so that it reads on a narrow terminal. */
export function formatStoreMerge(output: StoreMergePreview): string[] {
    const into = output.mode === 'markets' ? 'Markets' : 'SalesChannels';
    const heading = `Merge ${output.sources.join(', ')} into the ${into} of ${output.target}`;
    if (output.blocking.length) {
        return [heading, 'It cannot be merged:', ...output.blocking.map(b => `  ${b.message}`)];
    }
    const { roleAssignments: roles, catalog } = output;
    const exclusions = catalog.exclusions;
    return [
        heading,
        ...section(
            'Role assignments which widen (they see every merged Store):',
            roles.widened.map(w => `  ${w.user}: ${w.role}, from ${w.from}`),
        ),
        `  ${roles.moved} moved, ${roles.duplicates} dropped as the target has them`,
        ...section(
            'Markets:',
            output.markets.map(m =>
                m.mergedInto
                    ? `  ${m.code} (${m.from}, ${m.currencyCode}): merged into ${m.mergedInto}`
                    : `  ${m.code} (${m.from}, ${m.currencyCode}): moved${renamed(m.movedAs)}`,
            ),
        ),
        ...section(
            'Tokens (every one opens the target Store):',
            output.salesChannels.map(
                c =>
                    `  ${c.token}: SalesChannel ${c.code}${renamed(c.movedAs)} from ${c.from}, default Market ${c.defaultMarket ?? 'none'}` +
                    (c.allowedMarkets ? `, limited to ${c.allowedMarkets.join(', ')}` : ''),
            ),
        ),
        'Catalog:',
        `  The target Store becomes ${catalog.globalCatalog}`,
        `  Rows: ${catalog.rows.moved} moved, ${catalog.rows.duplicates} dropped, ${catalog.rows.written} written, ${catalog.rows.changed} changed`,
        `  Exclusion rows: ${exclusions.marketProducts + exclusions.marketVariants} for Markets, ${
            exclusions.salesChannelProducts + exclusions.salesChannelVariants
        } for SalesChannels`,
        ...section(
            '  Collections which only some of the Stores listed, now listed in every Market:',
            catalog.widenedCollections.map(c => `    ${c}`),
            '    none',
        ),
        ...section(
            'Price lists:',
            output.priceLists.map(l => {
                const markets = l.markets ? ` (${l.markets.join(', ')})` : '';
                const what = {
                    base: `the target's ${l.currencyCode} base list`,
                    'market-limited': `a list limited to its Markets${markets}, priority 1`,
                    'limited-to-markets': `limited to the Markets of its Store${markets}`,
                    disabled: 'disabled: its Store had no Market in its currency',
                    'entries-merged': `merged into the target's ${l.currencyCode} base list (${l.entries ?? 0} entries added), and removed`,
                    widened: 'widened: it now applies in every SalesChannel',
                    moved: 'moved',
                }[l.action];
                return `  ${l.code} (${l.from}, ${l.currencyCode})${renamed(l.movedAs)}: ${what}`;
            }),
        ),
        ...section(
            'Promotions:',
            output.promotions.map(p => {
                const changes = [
                    p.removed ? `${p.removed} duplicate(s) removed` : '',
                    p.usagesMoved ? `${p.usagesMoved} usage(s) of the duplicates counted` : '',
                    p.limitedToSalesChannels
                        ? `limited to the SalesChannels ${p.limitedToSalesChannels.join(', ')}`
                        : '',
                ].filter(Boolean);
                return `  ${p.name}${p.couponCode ? ` (${p.couponCode})` : ''} of ${p.stores.join(', ')}: ${changes.join('; ') || 'moved'}`;
            }),
        ),
        ...section(
            'Shipping methods:',
            output.shippingMethods.map(
                m =>
                    `  ${m.code} (${m.from}): ${m.action}${renamed(m.movedAs)}` +
                    (m.action === 'widened' || m.widened
                        ? ', now offered wherever the merged Store sells'
                        : ''),
            ),
        ),
        ...section(
            'Payment methods:',
            output.paymentMethods.map(
                m =>
                    `  ${m.code} (${m.from}): ${m.action}${m.markets ? ` (${m.markets.join(', ')})` : ''}` +
                    (m.salesChannels ? `, limited to the SalesChannels ${m.salesChannels.join(', ')}` : '') +
                    (m.referencesMoved ? `, ${m.referencesMoved} reference(s) moved to the kept method` : ''),
            ),
        ),
        ...section(
            'Stock locations given to a Market or SalesChannel:',
            output.stockLocations.map(s => `  ${s.market ?? s.salesChannel}: ${s.locations.join(', ')}`),
        ),
        `Customers: ${output.customers.moved} links moved, ${output.customers.duplicates} the target had`,
        ...section(
            'Orders which move:',
            Object.entries(output.orders).map(([store, n]) => `  ${store}: ${n}`),
        ),
        `Settings: ${output.settings.moved} moved`,
        ...section(
            '  Kept with the target value:',
            output.settings.conflicts.map(c => `    ${c.key} (${c.scope})`),
            '    none',
        ),
        ...section(
            'Store settings which differ (the target value applies):',
            output.storeSettingDifferences.map(
                d => `  ${d.store}.${d.field}: ${String(d.value)}, target ${String(d.target)}`,
            ),
        ),
        `Removed Stores: ${output.removedStores.join(', ')}`,
        ...output.notes,
    ];
}

export function render(output: StoreMergePreview): void {
    const lines = formatStoreMerge(output);
    if (output.blocking.length) {
        log.error(lines.join('\n'));
        return;
    }
    log.info(lines.join('\n'));
    log.message(
        output.applied
            ? 'The Stores were merged.'
            : 'Nothing was changed. Run the command again with --apply to merge, after a backup of the database.',
    );
}
