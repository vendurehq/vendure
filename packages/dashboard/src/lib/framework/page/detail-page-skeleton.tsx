import { Card, CardFooter, CardTitle } from '@/vdb/components/ui/card.js';
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from '@/vdb/components/ui/field.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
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
     * - `fields`: the fields listed in `fields`, one under the other.
     */
    content?: 'form' | 'table' | 'list' | 'field' | 'media' | 'custom-fields' | 'fields';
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
     * The editor and the assets field of a form as they draw for an entity
     * without a description and without assets: the editor at its least
     * height, and the add-asset tile in place of the featured asset.
     */
    empty?: boolean;
    /** The fields of a `fields` block, in order. */
    fields?: DetailPageSkeletonField[];
    /**
     * A `table` block in the shape of the page's own table on its first load:
     * its columns, its selection column, its pagination row and as many rows
     * as it will draw. Without it, a table of five columns and `rows` rows.
     */
    table?: DetailPageSkeletonTable;
}

/**
 * A field of a `fields` block:
 *
 * - `switch`: a label, a switch and a description of `descriptionLines` lines.
 * - `operations`: saved configurable operations, such as collection filters,
 *   as `ConfigurableOperationMultiSelector` draws them while their definitions
 *   load: `rows` sentence rows and the add button.
 */
export type DetailPageSkeletonField =
    | { control: 'switch'; descriptionLines?: number }
    | { control: 'operations'; rows: number };

/**
 * The table of a `table` block, as the page's `DataTable` draws it.
 */
export interface DetailPageSkeletonTable {
    /**
     * One entry per column, in order, with the column's `meta.width` and
     * `meta.contentInset`, so the column row has the table's widths, and the
     * column's skeleton cell when the table sets one in `skeletonCells`, so
     * the rows have the table's row height.
     */
    columns: Array<Pick<DataTableColumnMeta, 'width' | 'contentInset'> & { skeleton?: React.ReactNode }>;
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
    empty,
}: Readonly<{ rows: number; editor?: boolean; media?: boolean; empty?: boolean }>) {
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
                            {/* Empty, the editor is its toolbar (51px) and its least content height (64px). */}
                            <FieldSkeleton className={empty ? 'h-29.25 w-full' : 'h-28 w-full'} />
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
                        {/* Without assets, the add-asset tile; with them, the featured asset. */}
                        <Skeleton className={empty ? 'size-16' : 'size-34'} />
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

function SwitchFieldSkeleton({ descriptionLines = 0 }: Readonly<{ descriptionLines?: number }>) {
    return (
        <Field>
            <FieldLabel>
                <Skeleton className="h-[1lh] w-24" />
            </FieldLabel>
            {/* The size of the default Switch. */}
            <Skeleton className="h-[18.4px] w-8 rounded-full" />
            {descriptionLines > 0 && (
                <FieldDescription>
                    {Array.from({ length: descriptionLines }, (_, index) => (
                        <span key={index} className="flex h-lh items-center">
                            <Skeleton
                                className={
                                    index === descriptionLines - 1 ? 'h-[0.8lh] w-2/3' : 'h-[0.8lh] w-full'
                                }
                            />
                        </span>
                    ))}
                </FieldDescription>
            )}
        </Field>
    );
}

/** The loading state of `ConfigurableOperationMultiSelector` in a field without a label. */
function OperationsFieldSkeleton({ rows }: Readonly<{ rows: number }>) {
    return (
        <Field>
            <div className="mt-4 space-y-4">
                {rows > 0 && (
                    <div>
                        {Array.from({ length: rows }, (_, index) => (
                            <React.Fragment key={index}>
                                {index > 0 && <div className="my-1.5 border-t" />}
                                <div className="flex h-8.5 items-center justify-between gap-2">
                                    <Skeleton className="h-[0.8lh] w-64 max-w-full" />
                                    <div className="flex shrink-0 items-center gap-2">
                                        <Skeleton className="size-6" />
                                        <Skeleton className="size-6" />
                                    </div>
                                </div>
                            </React.Fragment>
                        ))}
                    </div>
                )}
                <div className="pt-2">
                    <Skeleton className="h-8.5 w-44" />
                </div>
            </div>
        </Field>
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
            table.columns.map(({ skeleton: _skeleton, ...meta }, index) => ({
                id: `column-${index}`,
                header: () => <Skeleton className="h-[0.8lh] w-16" />,
                meta,
            })),
        [table.columns],
    );
    const skeletonCells = React.useMemo(
        () =>
            Object.fromEntries(
                table.columns.flatMap(({ skeleton }, index) =>
                    skeleton === undefined ? [] : [[`column-${index}`, skeleton]],
                ),
            ),
        [table.columns],
    );
    return (
        <UiDataTable
            rows={undefined}
            columns={columns}
            isLoading
            expectedTotal={expectedTotal}
            skeletonCells={skeletonCells}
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
 * The custom fields card of `CustomFieldsPageBlock`: one field per custom
 * field of the entity, in the same two-column grid.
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
            <div className="grid gap-6 @md:grid-cols-2">
                {Array.from({ length: fields }, (_, index) => (
                    <FieldSkeleton key={index} />
                ))}
            </div>
        </PageBlock>
    );
}

/**
 * `column` and `blockId` stay props of their own, as on `PageBlock`: `PageLayout`
 * reads them from its children to sort the blocks into columns.
 */
function BlockSkeleton(block: Readonly<DetailPageSkeletonBlock>) {
    const { column, blockId, content = 'form', title } = block;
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
                    empty={block.empty}
                />
            )}
            {content === 'fields' &&
                block.fields?.map((field, index) =>
                    field.control === 'switch' ? (
                        <SwitchFieldSkeleton key={index} descriptionLines={field.descriptionLines} />
                    ) : (
                        <OperationsFieldSkeleton key={index} rows={field.rows} />
                    ),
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
