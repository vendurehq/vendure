import { Card, CardFooter, CardTitle } from '@/vdb/components/ui/card.js';
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/vdb/components/ui/field.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { useTranslatedFieldInPageBlock } from '@/vdb/framework/layout-engine/page-block-provider.js';
import {
    DetailFormGrid,
    PageBlock,
    PageBlockProps,
    PageLayout,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { PageContext } from '@/vdb/framework/layout-engine/page-provider.js';
import { PageSkeletonContext } from '@/vdb/framework/layout-engine/page-skeleton-context.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useIsServerConfigLoaded } from '@/vdb/hooks/use-server-config.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { hasTranslatedCustomField } from '@/vdb/utils/translated-custom-fields.js';
import { useLingui } from '@lingui/react/macro';
import { useParams } from '@tanstack/react-router';
import { ColumnDef } from '@tanstack/react-table';
import {
    type DataTableColumnMeta,
    DataTable as UiDataTable,
    useRememberedListTotal,
} from '@vendure-io/ui/components/molecules/data-table/data-table';
import React from 'react';

/**
 * One block of a {@link DetailPageSkeletonLayout}: a card in the page's own
 * column and order, drawn as a skeleton of what it holds.
 */
export interface DetailPageSkeletonBlock {
    column: PageBlockProps['column'];
    /**
     * The `blockId` of the page's block. Extension blocks registered for the
     * page are placed before, after or instead of the block with this id.
     */
    blockId: string;
    /**
     * What the block holds:
     *
     * - `form` (default): rows of two fields.
     * - `table`: a data table with its header, column row, rows and pagination.
     * - `list`: lines of text or chips.
     * - `field`: one input, without a label, such as a chips field.
     * - `media`: an image or preview, with `rows` lines under it.
     * - `custom-fields`: the fields of `entityType`, as `CustomFieldsPageBlock`
     *   draws them. Nothing when the entity has no custom fields.
     */
    content?: 'form' | 'table' | 'list' | 'field' | 'media' | 'custom-fields';
    /** The entity type of a `custom-fields` block. */
    entityType?: string;
    /** Rows of fields, table rows or lines. */
    rows?: number;
    /** The block has a title row. Tables always have one. */
    title?: boolean;
    /** A form with a text editor after its first row. */
    editor?: boolean;
    /**
     * A form with an assets field after its rows: a label and the featured
     * asset, as on the Product and Product Variant pages.
     */
    media?: boolean;
    /**
     * A form with translated fields. When the page has several content languages, its header
     * holds the language select, so the skeleton keeps that row.
     */
    translated?: boolean;
    /**
     * A `table` block in the shape of the page's own table on its first load:
     * its columns, its selection column, its pagination row and as many rows
     * as it will draw. Without it, a table of five columns and `rows` rows.
     */
    table?: DetailPageSkeletonTable;
    /** The page shows the block only to an administrator of several Stores. */
    severalStores?: boolean;
}

/**
 * The table of a `table` block, as the page's `DataTable` draws it.
 */
export interface DetailPageSkeletonTable {
    /**
     * One entry per column, in order, with the column's `meta.width` and
     * `meta.contentInset`, so the column row has the table's widths.
     */
    columns: Array<Pick<DataTableColumnMeta, 'width' | 'contentInset'>>;
    /** The table has a selection column (it has bulk actions). */
    selectable?: boolean;
    /**
     * The `rowCountKey` of the table, from the route params. The skeleton draws
     * as many rows as the table remembers under it, at most one page. Without
     * it, or when nothing is remembered, one page of 10 rows.
     */
    rowCountKey?: (params: Record<string, string>) => string;
}

/**
 * The shape of a detail page while its route loads, set as the
 * `pendingSkeleton` static data of the route. The blocks go through
 * `PageLayout`, so the skeleton has the page's columns, and the extension
 * blocks registered for `pageId` show as skeleton cards where the page puts them.
 *
 * @example
 * ```tsx
 * export const Route = createFileRoute('/_authenticated/_products/products_/$id')({
 *     staticData: {
 *         pendingSkeleton: {
 *             pageId: 'product-detail',
 *             blocks: [
 *                 { column: 'main', blockId: 'main-form', editor: true },
 *                 { column: 'main', blockId: 'product-variants-table', content: 'table' },
 *                 { column: 'side', blockId: 'facet-values', content: 'field', title: true },
 *             ],
 *         },
 *     },
 * });
 * ```
 */
export interface DetailPageSkeletonLayout {
    pageId?: string;
    blocks: DetailPageSkeletonBlock[];
}

/** The shape for a detail route that does not set its own. */
export const DEFAULT_DETAIL_SKELETON: DetailPageSkeletonLayout = {
    blocks: [
        { column: 'main', blockId: 'main-form', rows: 2, editor: true },
        { column: 'side', blockId: 'side-1', content: 'list', rows: 2, title: true },
        { column: 'side', blockId: 'side-2', content: 'list', rows: 3, title: true },
    ],
};

const TABLE_ROWS = 10;
const TABLE_COLUMNS = 5;

function FieldSkeleton({ className }: Readonly<{ className?: string }>) {
    return (
        <Field>
            <FieldLabel>
                <Skeleton className="h-[1lh] w-24" />
            </FieldLabel>
            <Skeleton className={className ?? 'h-8.5 w-full'} />
        </Field>
    );
}

function FormSkeleton({
    rows,
    editor,
    media,
    translated = false,
}: Readonly<{ rows: number } & Pick<DetailPageSkeletonBlock, 'editor' | 'media' | 'translated'>>) {
    useTranslatedFieldInPageBlock(translated);
    return (
        <>
            {Array.from({ length: rows }, (_, index) => (
                <React.Fragment key={index}>
                    <DetailFormGrid>
                        <FieldSkeleton />
                        <FieldSkeleton />
                    </DetailFormGrid>
                    {editor && index === 0 && (
                        <div className="mb-6">
                            <FieldSkeleton className="h-28 w-full" />
                        </div>
                    )}
                </React.Fragment>
            ))}
            {media && (
                // The full-size EntityAssets: the featured asset is two thumbnail rows tall, in the
                // left column of the form grid.
                <div className="grid @md:grid-cols-2 gap-6">
                    <FieldSet>
                        <FieldLegend variant="label">
                            <Skeleton className="h-[1lh] w-16" />
                        </FieldLegend>
                        <Skeleton className="size-34" />
                    </FieldSet>
                </div>
            )}
        </>
    );
}

function ListSkeleton({ rows }: Readonly<{ rows: number }>) {
    return (
        <div className="space-y-3">
            {Array.from({ length: rows }, (_, index) => (
                <Skeleton key={index} className="h-6 w-full" />
            ))}
        </div>
    );
}

const tableColumns: ColumnDef<unknown>[] = Array.from({ length: TABLE_COLUMNS }, (_, index) => ({
    id: `column-${index}`,
    header: () => <Skeleton className="h-[0.8lh] w-16" />,
}));

/**
 * The loading state of a data table in a bare block: the same card, header,
 * column row and rows as the table while its first page loads.
 */
function TableSkeleton({ rows }: Readonly<{ rows: number }>) {
    return (
        <Card>
            <UiDataTable
                frame="plain"
                // Undefined, not empty: the DataTable draws skeleton rows only before its first load.
                rows={undefined}
                columns={tableColumns}
                isLoading
                skeletonRowCount={rows}
                header={
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <Skeleton className="h-[1lh] w-32" />
                        <Skeleton className="h-8.5 w-40" />
                    </div>
                }
            />
            <CardFooter className="border-t">
                <div className="flex w-full items-center justify-between gap-4">
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-8.5 w-56" />
                </div>
            </CardFooter>
        </Card>
    );
}

const PAGE_SIZE = 10;
const noop = () => undefined;

/**
 * The first load of a page's `DataTable` with a title: the card, the title row
 * with its tools, the column row, the rows and the pagination row.
 */
function PageTableSkeleton({ table }: Readonly<{ table: DetailPageSkeletonTable }>) {
    const { t } = useLingui();
    const params = useParams({ strict: false }) as Record<string, string>;
    // Read as the table reads it, so both draw the same number of rows.
    const expectedTotal = useRememberedListTotal(table.rowCountKey?.(params), null);
    const columns = React.useMemo<ColumnDef<unknown>[]>(
        () =>
            table.columns.map((meta, index) => ({
                id: `column-${index}`,
                header: () => <Skeleton className="h-[0.8lh] w-16" />,
                meta,
            })),
        [table.columns],
    );
    return (
        <UiDataTable
            rows={undefined}
            columns={columns}
            isLoading
            expectedTotal={expectedTotal}
            pagination={{
                page: 1,
                pageSize: PAGE_SIZE,
                totalItems: null,
                onPageChange: noop,
                onPageSizeChange: noop,
            }}
            rowSelection={table.selectable ? { value: {}, onValueChange: noop } : undefined}
            // The table's label: its width places the page size select.
            labels={{ pagination: { pageSizeLabel: t`Rows per page` } }}
            header={
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>
                        <Skeleton className="h-[1lh] w-24" />
                    </CardTitle>
                    <Skeleton className="h-8.5 w-40" />
                </div>
            }
        />
    );
}

/**
 * The content of the custom fields card. It is a component of its own, because the hook looks for
 * the `PageBlock` around the component which calls it.
 */
function CustomFieldsGridSkeleton({ fields, translated }: Readonly<{ fields: number; translated: boolean }>) {
    useTranslatedFieldInPageBlock(translated);
    return (
        <div className="grid gap-6 @md:grid-cols-2">
            {Array.from({ length: fields }, (_, index) => (
                <FieldSkeleton key={index} />
            ))}
        </div>
    );
}

/**
 * The custom fields card of `CustomFieldsPageBlock`: one field per custom
 * field of the entity, in the same two-column grid, and the row of the
 * language select when a custom field is translated, on any tab.
 */
function CustomFieldsSkeleton({ column, blockId, entityType }: Readonly<DetailPageSkeletonBlock>) {
    const customFields = useCustomFieldConfig(entityType ?? '');
    const isServerConfigLoaded = useIsServerConfigLoaded();
    const tab = customFields?.[0]?.ui?.tab;
    const fields = isServerConfigLoaded
        ? (customFields ?? []).filter(field => field.ui?.tab === tab).length
        : 2;
    if (fields === 0) {
        return null;
    }
    return (
        <PageBlock column={column} blockId={blockId}>
            <CustomFieldsGridSkeleton fields={fields} translated={hasTranslatedCustomField(customFields)} />
        </PageBlock>
    );
}

/**
 * `column` and `blockId` stay props of their own, as on `PageBlock`: `PageLayout`
 * reads them from its children to sort the blocks into columns.
 */
function BlockSkeleton(block: Readonly<DetailPageSkeletonBlock>) {
    const { column, blockId, content = 'form', title } = block;
    if (block.severalStores) {
        return <SeveralStoresBlockSkeleton {...block} />;
    }
    if (content === 'custom-fields') {
        return <CustomFieldsSkeleton {...block} />;
    }
    if (content === 'table') {
        return (
            <PageBlock column={column} blockId={blockId} layout="bare">
                {block.table ? (
                    <PageTableSkeleton table={block.table} />
                ) : (
                    <TableSkeleton rows={block.rows ?? TABLE_ROWS} />
                )}
            </PageBlock>
        );
    }
    return (
        <PageBlock
            column={column}
            blockId={blockId}
            title={title ? <Skeleton className="h-[1lh] w-28" /> : undefined}
        >
            {content === 'form' && (
                <FormSkeleton
                    rows={block.rows ?? 1}
                    editor={block.editor}
                    media={block.media}
                    translated={block.translated}
                />
            )}
            {content === 'list' && <ListSkeleton rows={block.rows ?? 2} />}
            {content === 'field' && <Skeleton className="h-8.5 w-full" />}
            {content === 'media' && (
                <div className="space-y-4">
                    <Skeleton className={column === 'side' ? 'h-40 w-full' : 'h-75 w-full'} />
                    {block.rows ? <ListSkeleton rows={block.rows} /> : null}
                </div>
            )}
        </PageBlock>
    );
}

function SeveralStoresBlockSkeleton(block: Readonly<DetailPageSkeletonBlock>) {
    return useStoreCount() > 1 ? <BlockSkeleton {...block} severalStores={false} /> : null;
}

/**
 * The blocks of a detail page as skeletons, laid out by `PageLayout`.
 */
export function DetailPageSkeletonBlocks({ layout }: Readonly<{ layout: DetailPageSkeletonLayout }>) {
    return (
        <PageContext.Provider value={{ pageId: layout.pageId }}>
            <PageSkeletonContext.Provider value={true}>
                <PageLayout>
                    {layout.blocks.map(block => (
                        <BlockSkeleton key={block.blockId} {...block} />
                    ))}
                </PageLayout>
            </PageSkeletonContext.Provider>
        </PageContext.Provider>
    );
}
