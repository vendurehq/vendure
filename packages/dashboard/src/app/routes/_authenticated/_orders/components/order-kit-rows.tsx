import { DetailPageButton } from '@/vdb/components/shared/detail-page-button.js';
import { Badge } from '@/vdb/components/ui/badge.js';
import { Trans } from '@lingui/react/macro';
import { ReactNode } from 'react';

import { getOrderTableRows } from '../utils/order-line-groups.js';
import { Order } from '../utils/order-types.js';

type OrderLine = Order['lines'][number];
export type OrderLineGroup = Order['lineGroups'][number];

/**
 * A row of the order tables. The header row of a kit has the fields of a line, so that the line
 * columns can show it, and `kitGroup`. A line of a kit has `isKitLine`.
 */
export type OrderTableRowData = OrderLine & {
    kitGroup?: OrderLineGroup;
    isKitLine?: boolean;
};

/**
 * Returns the rows of an order table: each kit as a header row with its lines below it.
 */
export function getOrderTableRowData(
    lines: OrderLine[],
    lineGroups: OrderLineGroup[] | undefined,
): OrderTableRowData[] {
    return getOrderTableRows(lines, lineGroups).map(row => {
        if (row.type === 'kit') {
            return getKitHeaderRow(row.group, row.lines);
        }
        if (row.type === 'kit-line') {
            return { ...row.line, isKitLine: true };
        }
        return row.line;
    });
}

function getKitHeaderRow(group: OrderLineGroup, lines: OrderLine[]): OrderTableRowData {
    return {
        id: `kit-${group.id}`,
        kitGroup: group,
        featuredAsset: group.featuredAsset,
        productVariant: {
            id: group.productVariant.id,
            name: group.name,
            sku: group.sku,
            trackInventory: lines[0]?.productVariant.trackInventory,
            tracksInventory: lines[0]?.productVariant.tracksInventory,
            stockOnHand: 0,
        },
        quantity: group.quantity,
        unitPrice: group.unitPrice,
        unitPriceWithTax: group.unitPriceWithTax,
        linePrice: group.linePrice,
        linePriceWithTax: group.linePriceWithTax,
        lineTax: group.linePriceWithTax - group.linePrice,
        discountedLinePrice: group.discountedLinePrice,
        discountedLinePriceWithTax: group.discountedLinePriceWithTax,
        // A kit has no prorated price and no discounts or charges of its own: its lines have them
        proratedUnitPrice: null,
        proratedUnitPriceWithTax: null,
        discounts: [],
        charges: [],
        fulfillmentLines: [],
        group: null,
        groupQuantity: null,
    } as unknown as OrderTableRowData;
}

/**
 * The product cell of a kit header row and of a line of a kit. Returns `undefined` for a line
 * which is not part of a kit, so that the caller renders it as usual. Set `showSku` for a table
 * which has no SKU column.
 */
export function renderKitProductCell(
    row: OrderTableRowData,
    { link, showSku }: { link: boolean; showSku: boolean },
): ReactNode | undefined {
    const { kitGroup, isKitLine, productVariant } = row;
    if (kitGroup) {
        return (
            <div className="flex items-center gap-2" data-testid="order-kit-row">
                {link ? (
                    <DetailPageButton
                        id={productVariant.id}
                        label={kitGroup.name}
                        href={`/product-variants/${productVariant.id}`}
                    />
                ) : (
                    <span className="font-medium">{kitGroup.name}</span>
                )}
                <Badge variant="outline">
                    <Trans>Kit</Trans>
                </Badge>
                {showSku && <span className="text-muted-foreground text-xs">{kitGroup.sku}</span>}
            </div>
        );
    }
    if (isKitLine) {
        return (
            <div className="ps-6 text-muted-foreground" data-testid="order-kit-line">
                {link ? (
                    <DetailPageButton
                        id={productVariant.id}
                        label={productVariant.name}
                        href={`/product-variants/${productVariant.id}`}
                    />
                ) : (
                    productVariant.name
                )}
                <div className="text-xs">
                    <Trans>{row.groupQuantity} per kit</Trans>
                </div>
            </div>
        );
    }
    return undefined;
}
