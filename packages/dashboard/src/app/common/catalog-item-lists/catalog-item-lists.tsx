import { RelationSelector } from '@/vdb/components/data-input/relation-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { DataTableRowLink } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { XIcon } from 'lucide-react';
import { ReactNode } from 'react';
import { toast } from 'sonner';

import { CatalogItemKind } from './catalog-item-ids.js';
import {
    catalogProductOptionsDocument,
    catalogVariantOptionsDocument,
} from './catalog-item-lists.graphql.js';
import {
    CatalogItem,
    CatalogItemListsOptions,
    useCatalogItemLists,
    useStoreCatalogHeaders,
} from './use-catalog-item-lists.js';

export interface CatalogItemListsProps extends CatalogItemListsOptions {
    /** Says what the list means, for example that its items are not sold. */
    description?: ReactNode;
    /** False when the administrator may not change the list. */
    canUpdate: boolean;
}

/**
 * Two lists of Products and ProductVariants by id, each with a picker to add an item, such as a
 * Market's exclusions or a SalesChannel's assortment.
 */
export function CatalogItemLists({ description, canUpdate, ...options }: Readonly<CatalogItemListsProps>) {
    const { t } = useLingui();
    const lists = useCatalogItemLists(options);

    const save = async (run: () => Promise<unknown>) => {
        try {
            await run();
            toast.success(t`Saved the changes`);
        } catch (error) {
            toast.error(t`Failed to save the changes`, {
                description: error instanceof Error ? error.message : undefined,
            });
        }
    };

    return (
        <div className="flex flex-col gap-6">
            {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
            <CatalogItemTable
                kind="product"
                storeId={options.storeId}
                title={<Trans>Products</Trans>}
                items={lists.products}
                canUpdate={canUpdate}
                disabled={lists.isSaving}
                onAdd={id => save(() => lists.addItem('product', id))}
                onRemove={id => save(() => lists.removeItem('product', id))}
            />
            <CatalogItemTable
                kind="variant"
                storeId={options.storeId}
                title={<Trans>Product variants</Trans>}
                items={lists.variants}
                canUpdate={canUpdate}
                disabled={lists.isSaving}
                onAdd={id => save(() => lists.addItem('variant', id))}
                onRemove={id => save(() => lists.removeItem('variant', id))}
            />
        </div>
    );
}

function CatalogItemTable({
    kind,
    storeId,
    title,
    items,
    canUpdate,
    disabled,
    onAdd,
    onRemove,
}: Readonly<{
    kind: CatalogItemKind;
    storeId: string;
    title: ReactNode;
    items: CatalogItem[];
    canUpdate: boolean;
    disabled: boolean;
    onAdd: (id: string) => void;
    onRemove: (id: string) => void;
}>) {
    const { t } = useLingui();
    return (
        <div className="flex flex-col gap-2" data-testid={`catalog-item-list-${kind}`}>
            <div className="flex items-center justify-between">
                <h3 className="text-style-card-title">{title}</h3>
                {canUpdate ? (
                    <CatalogItemPicker kind={kind} storeId={storeId} disabled={disabled} onSelect={onAdd} />
                ) : null}
            </div>
            {items.length ? (
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                <Trans>Name</Trans>
                            </TableHead>
                            {kind === 'variant' ? (
                                <TableHead>
                                    <Trans>SKU</Trans>
                                </TableHead>
                            ) : null}
                            <TableHead />
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {items.map(item => (
                            <TableRow key={item.id} className="group/row">
                                <TableCell>
                                    <DataTableRowLink
                                        render={
                                            <Link
                                                to={
                                                    kind === 'product'
                                                        ? '/products/$id'
                                                        : '/product-variants/$id'
                                                }
                                                params={{ id: item.id }}
                                                preload={false}
                                            />
                                        }
                                    >
                                        {item.name ?? item.id}
                                    </DataTableRowLink>
                                </TableCell>
                                {kind === 'variant' ? <TableCell>{item.sku}</TableCell> : null}
                                <TableCell className="w-10">
                                    {canUpdate ? (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="relative z-10"
                                            disabled={disabled}
                                            aria-label={t`Remove`}
                                            onClick={() => onRemove(item.id)}
                                        >
                                            <XIcon />
                                        </Button>
                                    ) : null}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            ) : (
                <EmptyState size="sm" title={<Trans>None</Trans>} />
            )}
        </div>
    );
}

function CatalogItemPicker({
    kind,
    storeId,
    disabled,
    onSelect,
}: Readonly<{
    kind: CatalogItemKind;
    storeId: string;
    disabled: boolean;
    onSelect: (id: string) => void;
}>) {
    const { t } = useLingui();
    const headers = useStoreCatalogHeaders(storeId);
    return (
        <RelationSelector<{ id: string; name: string; sku?: string }>
            config={{
                listQuery: kind === 'product' ? catalogProductOptionsDocument : catalogVariantOptionsDocument,
                idKey: 'id',
                labelKey: 'name',
                placeholder: kind === 'product' ? t`Search products...` : t`Search variants...`,
                buildSearchFilter: term => ({ name: { contains: term } }),
                label: item => (item.sku ? `${item.name} (${item.sku})` : item.name),
                headers,
            }}
            selectorLabel={kind === 'product' ? <Trans>Add product</Trans> : <Trans>Add variant</Trans>}
            // Always empty: a picked item is added to the list at once
            value={undefined}
            disabled={disabled}
            onChange={id => {
                if (typeof id === 'string') {
                    onSelect(id);
                }
            }}
        />
    );
}
