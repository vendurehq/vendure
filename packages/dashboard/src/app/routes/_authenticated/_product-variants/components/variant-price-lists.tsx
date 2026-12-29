import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { CardTable } from '@/vdb/components/ui/card.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Field, FieldDescription, FieldError, FieldLabel, FieldTitle } from '@/vdb/components/ui/field.js';
import { Form } from '@/vdb/components/ui/form.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { OverriddenFormComponent } from '@/vdb/framework/form-engine/overridden-form-component.js';
import { DetailFormGrid, type PageBlockProps } from '@/vdb/framework/layout-engine/page-layout.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { MoreHorizontal, Tags, TriangleAlert } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { Controller, useFormState } from 'react-hook-form';

import { SetMarketPrice } from '../../../../common/prices/market-price/set-market-price.js';
import {
    PriceListAudience,
    PriceListStatus,
    PriceListTaxBasis,
} from '../../../../common/prices/price-list-labels.js';
import type { VariantPriceEditor } from '../../../../common/prices/use-variant-price-editor.js';
import { usePriceAudiences } from '../../../../common/prices/use-variant-price-lists.js';
import {
    estimateMarket,
    inheritedPrice,
    isSharedDefault,
    priceKey,
    readableList,
    type MarketReach,
} from '../../../../common/prices/variant-prices.js';
import { hasSeveralStores } from '../utils/store-rows.js';

import { AddVariantPrice } from './add-variant-price.js';
import {
    groupsToShowFirst,
    useVariantPriceGroups,
    type VariantPriceGroup,
} from './use-variant-price-groups.js';
import { VariantPriceDetail } from './variant-price-detail.js';

// Marks the `variant-price-lists` position for extension blocks that go before, after
// or instead of the price editor. PageLayout decides, with its permission, shouldRender and
// skeleton rules, whether this anchor renders. The editor in Price and tax shows only while
// it does, so a replacement block hides it. The callback runs before paint.
export function VariantPriceListsAnchor({
    onVisibilityChange,
}: Readonly<
    Pick<PageBlockProps, 'column' | 'blockId'> & { onVisibilityChange: (visible: boolean) => void }
>) {
    useLayoutEffect(() => {
        onVisibilityChange(true);
        return () => onVisibilityChange(false);
    }, [onVisibilityChange]);
    return null;
}

type Audiences = ReturnType<typeof usePriceAudiences>;

/** The most Markets or Stores a price names before it counts the others. */
const MAX_NAMED_PLACES = 4;

/** What a price shows, and what the operator may do with it, in the table or in the single field. */
function usePriceEntry(editor: VariantPriceEditor, index: number, reach: MarketReach) {
    const { t } = useLingui();
    const [editing, setEditing] = useState(false);
    const [showFields, setShowFields] = useState(false);
    const { errors, dirtyFields } = useFormState({
        control: editor.form.control,
        name: `rows.${index}.customFields`,
    });
    const row = editor.rows[index];
    const { list, minQuantity, type } = row;
    const percent = type === 'PERCENTAGE_DISCOUNT';
    const value = editor.amount(row);
    const allowed = editor.canEdit(list, minQuantity);
    // A change to the shared default reaches every Store without a price of its own, and one with
    // an unknown reach may too. Those take a click more. The Markets of any other price are beside it.
    // A shop with one Store shares nothing. Without the Stores, the reach of a price is not known.
    const { data: stores } = editor.context.stores;
    const shared =
        (!stores || hasSeveralStores(stores)) &&
        (!reach.complete || (list.owner?.kind === 'GLOBAL' && reach.names.length > 1));
    const locked = shared && !!row.id && !editing;
    const displayFields =
        showFields ||
        errors.rows?.[index]?.customFields ||
        dirtyFields.rows?.[index]?.customFields ||
        editor.customFields.some(field => field.nullable === false) ||
        Object.entries(row.customFields ?? {}).some(
            ([key, field]) =>
                key !== '__typename' &&
                field != null &&
                field !== '' &&
                (!Array.isArray(field) || field.length > 0),
        );
    const store = stores?.items.find(item => item.store.id === list.owner?.storeId)?.store;
    const ownerCode = store?.code ?? list.code;
    const { setFocus } = editor.form;
    useEffect(() => {
        if (editing || !row.id) setFocus(`rows.${index}.value`, { shouldSelect: true });
    }, [editing, index, row.id, setFocus]);
    return {
        editor,
        index,
        row,
        list,
        reach,
        percent,
        value,
        allowed,
        locked,
        displayFields: !!displayFields,
        fieldId: `variant-price-${index}`,
        name: percent
            ? t`Percentage off for ${list.name} (${ownerCode}, ${list.currencyCode}), quantity ${minQuantity}`
            : t`Price for ${list.name} (${ownerCode}, ${list.currencyCode}), quantity ${minQuantity}`,
        failed: editor.failed.get(priceKey(row)),
        market: value != null ? estimateMarket(row, reach, editor.context.activeMarket) : undefined,
        unlock: () => setEditing(true),
        openFields: () => setShowFields(true),
        remove: (remove: boolean) =>
            editor.form.setValue(`rows.${index}.remove`, remove, {
                shouldDirty: true,
                shouldValidate: true,
            }),
        discard: () => editor.setRows(editor.rows.filter((_, i) => i !== index)),
    };
}

type PriceEntry = ReturnType<typeof usePriceEntry>;

function PriceInput({ entry, describedBy }: Readonly<{ entry: PriceEntry; describedBy?: string }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const { editor, index, row, list, percent, value, fieldId } = entry;
    if (!entry.allowed || entry.locked || row.remove) {
        const text =
            value == null
                ? t`Price missing`
                : percent
                  ? t`${value}% off`
                  : formatCurrency(value, list.currencyCode);
        return (
            <output id={fieldId} className="text-sm font-medium tabular-nums">
                {row.remove ? <s className="font-normal text-muted-foreground">{text}</s> : text}
            </output>
        );
    }
    const priceField = editor.priceFields.get(priceKey(row));
    return (
        <Controller
            control={editor.form.control}
            name={`rows.${index}.value`}
            render={({ field }) => {
                const input = (
                    <MoneyInput
                        {...field}
                        id={fieldId}
                        aria-label={entry.name}
                        aria-invalid={value === undefined || !!entry.failed}
                        aria-describedby={describedBy}
                        className="tabular-nums"
                        type={percent ? 'percentage' : 'money'}
                        currency={list.currencyCode}
                        allowEmpty
                        value={value}
                        onChange={next => field.onChange(editor.formatValue(next ?? null, row.type))}
                    />
                );
                if (!priceField) return input;
                return (
                    <OverriddenFormComponent
                        fieldName={priceField}
                        field={{
                            ...field,
                            name: priceField,
                            value,
                            onChange: (next: number | null) =>
                                field.onChange(editor.formatValue(next, row.type)),
                        }}
                    >
                        {input}
                    </OverriddenFormComponent>
                );
            }}
        />
    );
}

/** What the operator may do with a price: the menu of its actions, or why there is none. */
function PriceActions({ entry, children }: Readonly<{ entry: PriceEntry; children?: ReactNode }>) {
    const { t } = useLingui();
    const { editor, row, name } = entry;
    if (!entry.allowed) {
        return (
            <span className="text-xs text-muted-foreground">
                <Trans>Read only</Trans>
            </span>
        );
    }
    if (entry.locked || row.remove) return null;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={t`More actions for ${name}`}
                    />
                }
            >
                <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
                {children}
                {!entry.displayFields && editor.customFields.some(field => !field.readonly) && (
                    <DropdownMenuItem onClick={entry.openFields}>
                        <Trans>Edit custom fields</Trans>
                    </DropdownMenuItem>
                )}
                <DropdownMenuItem
                    variant="destructive"
                    onClick={() => (row.id ? entry.remove(true) : entry.discard())}
                >
                    {row.id ? <Trans>Remove price</Trans> : <Trans>Discard price</Trans>}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function UnlockButton({ entry }: Readonly<{ entry: PriceEntry }>) {
    if (!entry.allowed || !entry.locked || entry.row.remove) return null;
    return (
        <Button type="button" size="sm" variant="outline" onClick={entry.unlock}>
            <Trans>Edit shared price</Trans>
        </Button>
    );
}

function hasPriceDetails({ row, value, failed, displayFields, editor, market }: PriceEntry) {
    return (
        row.remove ||
        value === undefined ||
        !!failed ||
        !!market ||
        (displayFields && editor.customFields.length > 0)
    );
}

/** What belongs to a price but not in its columns: errors, a pending removal and custom fields. */
function PriceDetails({ entry }: Readonly<{ entry: PriceEntry }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const { editor, index, row, list, percent, value, failed, market, fieldId } = entry;
    const { minQuantity } = row;
    const inherited = row.remove && minQuantity === 1 && inheritedPrice(list, editor.rows);
    const fallback = inherited ? editor.amount(inherited) : undefined;
    return (
        <div className="min-w-0 space-y-3">
            {row.remove && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Trans>Remove at quantity {minQuantity} on update.</Trans>
                    {inherited && fallback != null && (
                        <Trans>
                            The catalog will inherit {formatCurrency(fallback, list.currencyCode)} from{' '}
                            {inherited.list.name}.
                        </Trans>
                    )}
                    <Button type="button" size="sm" variant="outline" onClick={() => entry.remove(false)}>
                        <Trans>Undo</Trans>
                    </Button>
                </div>
            )}
            {!row.remove && market && (
                // Its own line: the estimate replaces a skeleton when the tax rates load.
                <FieldDescription id={`${fieldId}-tax`}>
                    <VariantPriceDetail
                        priceIncludesTax={list.pricesIncludeTax ?? market.pricesIncludeTax}
                        price={value}
                        currencyCode={list.currencyCode}
                        taxCategoryId={editor.taxCategoryId}
                    />
                </FieldDescription>
            )}
            {!row.remove && value === undefined && (
                <FieldError>
                    {percent
                        ? t`Enter a discount above 0 and up to 100%.`
                        : t`Enter a valid amount of zero or more.`}
                </FieldError>
            )}
            {failed && (
                <FieldError>
                    <Trans>Not saved. {failed}</Trans>
                </FieldError>
            )}
            {!row.remove && entry.displayFields && editor.customFields.length > 0 && (
                <Form {...editor.form}>
                    <CustomFieldsForm
                        entityType="PriceListEntry"
                        control={editor.form.control}
                        formPathPrefix={`rows.${index}`}
                        disabled={!entry.allowed || entry.locked}
                    />
                </Form>
            )}
        </div>
    );
}

/** The price of a shop with one Store and one Market: one field, as nothing else needs a name. */
function SinglePrice({
    editor,
    group,
    market,
}: Readonly<{ editor: VariantPriceEditor; group: VariantPriceGroup; market: string }>) {
    const [index] = group.indexes;
    return (
        <section data-testid="variant-price-list">
            {index === undefined ? (
                <Field>
                    <FieldTitle>
                        <Trans>Price</Trans>
                    </FieldTitle>
                    <MissingPrice editor={editor} group={group} />
                </Field>
            ) : (
                <SinglePriceEntry
                    // Keyed by row for the same reason as the rows of the table below.
                    key={`${editor.revision}:${index}`}
                    editor={editor}
                    group={group}
                    index={index}
                    market={market}
                />
            )}
        </section>
    );
}

function SinglePriceEntry({
    editor,
    group: { list, reach },
    index,
    market,
}: Readonly<{ editor: VariantPriceEditor; group: VariantPriceGroup; index: number; market: string }>) {
    const entry = usePriceEntry(editor, index, reach);
    const { fieldId } = entry;
    const canLink = useCanOpenList(editor, list);
    return (
        <div className="min-w-0 space-y-3" data-testid="variant-price-entry">
            <Field data-invalid={entry.value === undefined || !!entry.failed || undefined}>
                <FieldLabel htmlFor={fieldId}>
                    <Trans>Price</Trans>
                </FieldLabel>
                <div className="flex items-center gap-2">
                    <PriceInput
                        entry={entry}
                        describedBy={`${fieldId}-basis${entry.market ? ` ${fieldId}-tax` : ''}`}
                    />
                    <UnlockButton entry={entry} />
                    <PriceActions entry={entry}>
                        <DropdownMenuGroup>
                            <DropdownMenuLabel>
                                {market} · <Trans>Public</Trans>
                            </DropdownMenuLabel>
                            {canLink && (
                                <DropdownMenuItem
                                    render={<Link to="/price-lists/$id" params={{ id: list.id }} />}
                                >
                                    {list.name}
                                </DropdownMenuItem>
                            )}
                        </DropdownMenuGroup>
                    </PriceActions>
                </div>
                <FieldDescription id={`${fieldId}-basis`}>
                    <PriceListTaxBasis list={list} reach={reach} />
                </FieldDescription>
            </Field>
            {hasPriceDetails(entry) && <PriceDetails entry={entry} />}
        </div>
    );
}

function useCanOpenList(editor: VariantPriceEditor, list: VariantPriceGroup['list']) {
    const { hasPermissions } = usePermissions();
    return readableList(list, editor.context.scope) && hasPermissions(['ReadCatalog', 'ReadPriceList']);
}

function ListOwner({ list }: Readonly<{ list: VariantPriceGroup['list'] }>) {
    const { t } = useLingui();
    if (!list.owner) return null;
    return (
        <OwnerLabel
            owner={list.owner}
            globalLabel={isSharedDefault(list) ? t`Shared default` : t`All Stores`}
        />
    );
}

/** Adds the price that a Store needs, or says that the role cannot. */
function MissingPrice({
    editor,
    group: { list },
}: Readonly<{ editor: VariantPriceEditor; group: VariantPriceGroup }>) {
    const { t } = useLingui();
    if (!editor.canEdit(list, 1)) {
        return (
            <span className="text-xs text-muted-foreground">
                <Trans>Read only</Trans>
            </span>
        );
    }
    return (
        <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={t`Add price in ${list.name} (${list.currencyCode})`}
            onClick={() => editor.add(list, 1)}
        >
            <Trans>Add price</Trans>
        </Button>
    );
}

/**
 * The Markets or the Stores a price reaches, named up to a point, so that a shared price keeps to one
 * line. Nothing when the row already names the only place.
 */
function useReach({ list, reach, places }: VariantPriceGroup, severalStores: boolean) {
    const storeCodeLabel = useStoreCodeLabel();
    if (!reach.names.length) {
        if (isSharedDefault(list)) {
            return severalStores ? <Trans>No Store uses this price</Trans> : null;
        }
        return reach.complete ? <Trans>No matching Markets</Trans> : <Trans>Market coverage unknown</Trans>;
    }
    if (!places.names.length) {
        return null;
    }
    const names = places.names.slice(0, MAX_NAMED_PLACES);
    const named = names
        .map(({ storeCode, marketCode }) =>
            [storeCodeLabel(storeCode), marketCode].filter(Boolean).join(' · '),
        )
        .join(', ');
    const more = places.total - names.length;
    if (more <= 0) {
        return named;
    }
    return (
        <>
            {named}{' '}
            {places.unit === 'STORES' ? (
                <Plural value={more} one="and # more Store" other="and # more Stores" />
            ) : (
                <Plural value={more} one="and # more Market" other="and # more Markets" />
            )}
        </>
    );
}

function ListName({
    editor,
    group,
    audiences,
    severalStores,
}: Readonly<{
    editor: VariantPriceEditor;
    group: VariantPriceGroup;
    audiences: Audiences;
    severalStores: boolean;
}>) {
    const { list, reach, indexes, missing } = group;
    const canLink = useCanOpenList(editor, list);
    const quantities = indexes.map(index => editor.rows[index]);
    const percentage =
        list.percentageAdjustment != null || quantities.some(row => row.type === 'PERCENTAGE_DISCOUNT');
    const fixed = !percentage || quantities.some(row => row.type === 'FIXED_PRICE');
    // The shared default that no Store uses has nothing left to explain.
    const unused = isSharedDefault(list) && !reach.names.length;
    const facts = [
        useReach(group, severalStores),
        fixed && !unused && <PriceListTaxBasis list={list} reach={reach} />,
        percentage && <Trans>Discounts use the base price’s tax basis</Trans>,
    ].filter(Boolean);
    return (
        <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium">
                {canLink ? (
                    <TextLink render={<Link to="/price-lists/$id" params={{ id: list.id }} />}>
                        {list.name}
                    </TextLink>
                ) : (
                    list.name
                )}
                <PriceListStatus list={list} appearance="icon" />
                {missing && (
                    <StatusBadge tone="warning" appearance="icon">
                        <Trans>Missing</Trans>
                    </StatusBadge>
                )}
            </div>
            {facts.length > 0 && (
                <p className="text-xs text-muted-foreground">
                    {facts.map((fact, i) => (
                        <Fragment key={i}>
                            {i > 0 && ' · '}
                            {fact}
                        </Fragment>
                    ))}
                </p>
            )}
            {!reach.complete && !unused && (
                <p className="text-xs text-muted-foreground">
                    <Trans>Check list settings for exact coverage.</Trans>
                </p>
            )}
            {/* The columns that a narrow card has no room for. */}
            <p className="text-xs text-muted-foreground @xl:hidden">
                {severalStores && (
                    <>
                        <ListOwner list={list} />
                        {' · '}
                    </>
                )}
                <PriceListAudience list={list} audiences={audiences} />
            </p>
            {!canLink && (
                <p className="text-xs text-muted-foreground">
                    <Trans>List settings unavailable in this scope.</Trans>
                </p>
            )}
        </div>
    );
}

interface GroupRowsProps {
    editor: VariantPriceEditor;
    group: VariantPriceGroup;
    audiences: Audiences;
    severalStores: boolean;
    /** Sets a price of the Store in place of the shared default, for a role that can't edit that. */
    storePrice?: VariantPriceGroup['list'];
}

/** The columns that name the list, on the first row of the list only. */
function ListCells({ editor, group, audiences, severalStores }: Readonly<GroupRowsProps>) {
    return (
        <>
            <TableCell className="whitespace-normal">
                <ListName editor={editor} group={group} audiences={audiences} severalStores={severalStores} />
            </TableCell>
            {severalStores && (
                <TableCell className="hidden text-foreground-secondary @xl:table-cell">
                    <ListOwner list={group.list} />
                </TableCell>
            )}
            <TableCell className="hidden whitespace-normal text-foreground-secondary @xl:table-cell">
                <PriceListAudience list={group.list} audiences={audiences} />
            </TableCell>
        </>
    );
}

function PriceEntryRow({
    index,
    first,
    ...props
}: Readonly<GroupRowsProps & { index: number; first: boolean }>) {
    const { editor, group, severalStores, storePrice } = props;
    const entry = usePriceEntry(editor, index, group.reach);
    const { row, fieldId } = entry;
    return (
        <>
            <TableRow data-testid="variant-price-entry">
                {first ? (
                    <ListCells {...props} />
                ) : (
                    <>
                        <TableCell />
                        {severalStores && <TableCell className="hidden @xl:table-cell" />}
                        <TableCell className="hidden @xl:table-cell" />
                    </>
                )}
                <TableCell>
                    <FieldLabel
                        className="font-normal text-foreground-secondary tabular-nums"
                        htmlFor={fieldId}
                    >
                        {row.minQuantity}+
                    </FieldLabel>
                </TableCell>
                <TableCell>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <UnlockButton entry={entry} />
                        {!entry.allowed || entry.locked || row.remove ? (
                            <PriceInput entry={entry} />
                        ) : (
                            <div className="w-28 @xl:w-36">
                                <PriceInput
                                    entry={entry}
                                    describedBy={entry.market ? `${fieldId}-tax` : undefined}
                                />
                            </div>
                        )}
                    </div>
                </TableCell>
                <TableCell className="text-end">
                    {first && storePrice && !entry.allowed ? (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => editor.add(storePrice, 1)}
                        >
                            <Trans>Set Store price</Trans>
                        </Button>
                    ) : (
                        <PriceActions entry={entry} />
                    )}
                </TableCell>
            </TableRow>
            {hasPriceDetails(entry) && (
                <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={COLUMNS} className="pt-0 whitespace-normal">
                        <PriceDetails entry={entry} />
                    </TableCell>
                </TableRow>
            )}
        </>
    );
}

/** A list without a price at quantity one: a missing price, or a rule for the whole list. */
function ListOnlyRow(props: Readonly<GroupRowsProps>) {
    const { t } = useLingui();
    const { editor, group } = props;
    const { list, missing } = group;
    const adjustment = list.percentageAdjustment;
    return (
        <TableRow>
            <ListCells {...props} />
            <TableCell className="text-foreground-secondary tabular-nums">1+</TableCell>
            <TableCell className="text-end whitespace-normal">
                {missing || adjustment == null ? (
                    <MissingPrice editor={editor} group={group} />
                ) : (
                    <span className="tabular-nums">
                        {adjustment < 0
                            ? t`${-adjustment}% markup across the list`
                            : t`${adjustment}% off across the list`}
                    </span>
                )}
            </TableCell>
            <TableCell className="text-end">
                {!missing && adjustment != null && editor.canEdit(list, 1) && (
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={t`More actions for ${list.name}`}
                                />
                            }
                        >
                            <MoreHorizontal />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <DropdownMenuItem onClick={() => editor.add(list, 1)}>
                                <Trans>Override for this variant</Trans>
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </TableCell>
        </TableRow>
    );
}

function GroupRows(props: Readonly<GroupRowsProps>) {
    const { editor, group } = props;
    const { indexes, missing, list } = group;
    const withoutFirst = !indexes.some(index => editor.rows[index].minQuantity === 1);
    const listOnly = missing || (withoutFirst && list.percentageAdjustment != null);
    return (
        // One body per list, so that the lines are between the lists and not between the quantities
        // of one list.
        <TableBody className="border-b last:border-b-0 [&_tr]:border-0" data-testid="variant-price-list">
            {listOnly && <ListOnlyRow {...props} />}
            {indexes.map((index, position) => (
                <PriceEntryRow
                    // The form fields of a price are named by its row. A price whose row changes,
                    // as when a refetch inserts a price before it, gets new fields: renaming a
                    // field unregisters its old name and deletes the amount of the price now there.
                    key={`${editor.revision}:${index}:${priceKey(editor.rows[index])}`}
                    {...props}
                    index={index}
                    first={position === 0 && !listOnly}
                />
            ))}
        </TableBody>
    );
}

/** The columns of the table with a Store column. A cell may span more columns than there are. */
const COLUMNS = 6;

function PriceTable({
    editor,
    audiences,
    view,
}: Readonly<{
    editor: VariantPriceEditor;
    audiences: Audiences;
    view: ReturnType<typeof useVariantPriceGroups>;
}>) {
    const { t } = useLingui();
    const { groups, inheriting, changed, severalStores, manyStores } = view;
    const [showAll, setShowAll] = useState(false);
    const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
    const first = showAll ? groups : groupsToShowFirst(groups, changed, manyStores);
    // A row that was shown stays: a new price is no longer unusual once it is saved.
    if (first.some(({ list }) => !shown.has(list.id))) {
        setShown(new Set([...shown, ...first.map(({ list }) => list.id)]));
    }
    const visible = groups.filter(group => first.includes(group) || shown.has(group.list.id));
    const severalCurrencies = new Set(groups.map(({ list }) => list.currencyCode)).size > 1;
    const [onlyInheriting] = inheriting;
    const storePrice =
        inheriting.length === 1 && editor.canEdit(onlyInheriting, 1) ? onlyInheriting : undefined;
    return (
        <>
            <div className="-ms-(--card-ps) -me-(--card-px)">
                <CardTable className="my-0">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>
                                    <Trans>Price list</Trans>
                                </TableHead>
                                {severalStores && (
                                    <TableHead className="hidden @xl:table-cell">
                                        <Trans>Store</Trans>
                                    </TableHead>
                                )}
                                <TableHead className="hidden @xl:table-cell">
                                    <Trans>Audience</Trans>
                                </TableHead>
                                <TableHead>
                                    <Trans>Min qty</Trans>
                                </TableHead>
                                <TableHead className="text-end">
                                    <Trans>Price</Trans>
                                </TableHead>
                                <TableHead>
                                    <span className="sr-only">{t`Actions`}</span>
                                </TableHead>
                            </TableRow>
                        </TableHeader>
                        {visible.map((group, i) => {
                            const { currencyCode } = group.list;
                            return (
                                <Fragment key={group.list.id}>
                                    {severalCurrencies &&
                                        visible[i - 1]?.list.currencyCode !== currencyCode && (
                                            <TableBody className="border-b">
                                                <TableRow className="bg-muted/50 hover:bg-muted/50">
                                                    <TableHead
                                                        scope="rowgroup"
                                                        colSpan={COLUMNS}
                                                        className="h-8 text-xs"
                                                    >
                                                        {currencyCode}
                                                    </TableHead>
                                                </TableRow>
                                            </TableBody>
                                        )}
                                    <GroupRows
                                        editor={editor}
                                        group={group}
                                        audiences={audiences}
                                        severalStores={severalStores}
                                        storePrice={
                                            isSharedDefault(group.list) &&
                                            storePrice?.currencyCode === currencyCode
                                                ? storePrice
                                                : undefined
                                        }
                                    />
                                </Fragment>
                            );
                        })}
                    </Table>
                </CardTable>
            </div>
            {visible.length < groups.length && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ms-2.5"
                    onClick={() => setShowAll(true)}
                >
                    <Plural value={groups.length} one="Show # price list" other="Show all # price lists" />
                </Button>
            )}
        </>
    );
}

/** The tax category beside or under the prices, with one width in both places. */
function TaxCategoryField({ children }: Readonly<{ children: ReactNode }>) {
    return <div className="w-48 **:data-[slot=select-trigger]:w-full">{children}</div>;
}

export function VariantPriceLists({
    editor,
    taxCategory,
}: Readonly<{
    editor: VariantPriceEditor;
    /** The tax category of the variant, which sits beside the price or under the table. */
    taxCategory?: ReactNode;
}>) {
    const { t } = useLingui();
    const { entries, canReadLists } = editor.context;
    const view = useVariantPriceGroups(editor);
    const { options, groups, onlyMarket } = view;
    const audiences = usePriceAudiences(
        editor.context,
        editor.changedScope
            ? []
            : [...editor.rows.map(row => row.list), ...options.lists].filter(list =>
                  readableList(list, editor.context.scope),
              ),
    );
    // The tax category is a field of the variant, so it stays when the prices can't be shown.
    const withTaxCategory = (state: ReactNode) => (
        <div className="space-y-4">
            {state}
            <TaxCategoryField>{taxCategory}</TaxCategoryField>
        </div>
    );
    if (editor.changedScope && editor.isDirty) {
        return withTaxCategory(
            <ErrorState size="sm" title={t`Return to the previous scope to finish your price changes.`}>
                <Button type="button" variant="outline" onClick={editor.cancel}>
                    <Trans>Discard price changes</Trans>
                </Button>
            </ErrorState>,
        );
    }
    if (entries.isError && !entries.data) {
        return withTaxCategory(
            <ErrorState
                size="sm"
                icon={<TriangleAlert />}
                title={t`Could not load prices`}
                onRetry={() => void entries.refetch()}
            />,
        );
    }
    // The Stores decide which prices are shared and which places a price names
    if (editor.changedScope || entries.isLoading || editor.context.stores.isLoading) {
        return withTaxCategory(<LoadingState variant="spinner" />);
    }
    const canAdd = canReadLists && (editor.access.updateLists || editor.access.updateProducts);
    const [onlyGroup] = groups;

    return (
        <fieldset
            id="variant-price-lists"
            data-testid="variant-price-lists"
            className="min-w-0 space-y-4"
            disabled={editor.saving}
        >
            {!groups.length && !options.isLoading && (
                <EmptyState
                    size="sm"
                    icon={<Tags />}
                    title={t`This variant has no prices in any price list.`}
                />
            )}
            {onlyMarket && onlyGroup ? (
                <DetailFormGrid>
                    <SinglePrice editor={editor} group={onlyGroup} market={onlyMarket.code} />
                    <TaxCategoryField>{taxCategory}</TaxCategoryField>
                </DetailFormGrid>
            ) : groups.length ? (
                <PriceTable editor={editor} audiences={audiences} view={view} />
            ) : null}
            {(entries.isError || entries.data?.some(row => !row.priceList)) && (
                <ErrorState
                    size="sm"
                    title={t`Some prices could not be displayed`}
                    onRetry={() => void entries.refetch()}
                />
            )}
            {editor.context.stores.isError && (
                <ErrorState
                    size="sm"
                    title={t`Could not load Markets`}
                    onRetry={() => void editor.context.stores.refetch()}
                />
            )}
            {options.isError && (
                <ErrorState
                    size="sm"
                    title={t`Could not load price lists`}
                    onRetry={() => void options.refetch()}
                />
            )}
            {options.hasNextPage && (
                <Button
                    type="button"
                    variant="ghost"
                    disabled={options.isFetching}
                    onClick={() => void options.fetchNextPage()}
                >
                    <Trans>Load more</Trans>
                </Button>
            )}
            <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2">
                    {canAdd && <AddVariantPrice editor={editor} />}
                    {!onlyMarket && <SetMarketPrice editor={editor} />}
                    {!canReadLists && (
                        <span className="text-sm text-muted-foreground">
                            <Trans>Price list access is required to add prices.</Trans>
                        </span>
                    )}
                    {editor.isDirty && (
                        <Button type="button" variant="ghost" onClick={editor.cancel}>
                            <Trans>Cancel price changes</Trans>
                        </Button>
                    )}
                </div>
                {!(onlyMarket && onlyGroup) && <TaxCategoryField>{taxCategory}</TaxCategoryField>}
            </div>
        </fieldset>
    );
}
