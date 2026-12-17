import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Form } from '@/vdb/components/ui/form.js';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/vdb/components/ui/input-group.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { commonStates, StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { OverriddenFormComponent } from '@/vdb/framework/form-engine/overridden-form-component.js';
import { type PageBlockProps } from '@/vdb/framework/layout-engine/page-layout.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { MoreHorizontal, Tags, TriangleAlert } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useState } from 'react';
import { Controller, useFormState } from 'react-hook-form';

import {
    usePriceAudiences,
    usePriceOptions,
    type VariantPriceList,
} from '../../_price-lists/hooks/use-variant-price-lists.js';
import {
    canPriceProduct,
    comparePrices,
    estimateMarket,
    inheritedPrice,
    isSharedDefault,
    marketReach,
    needsBasePrice,
    priceKey,
    readableList,
    taxBasis,
    type MarketReach,
} from '../utils/variant-prices.js';

import { AddVariantPrice } from './add-variant-price.js';
import { SetMarketPrice } from './market-price/set-market-price.js';
import type { VariantPriceEditor } from './use-variant-price-editor.js';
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

function ListStatus({ list }: Readonly<{ list: VariantPriceList }>) {
    const { formatDate } = useLocalFormat();
    if (!list.enabled) {
        return (
            <StatusBadge tone={commonStates.entries.disabled.tone}>
                <Trans>Disabled</Trans>
            </StatusBadge>
        );
    }
    if (list.validFrom && Date.parse(list.validFrom) > Date.now()) {
        return (
            <StatusBadge tone={commonStates.entries.pending.tone} icon={false}>
                <Trans>Scheduled for {formatDate(list.validFrom)}</Trans>
            </StatusBadge>
        );
    }
    if (list.validUntil && Date.parse(list.validUntil) <= Date.now()) {
        return (
            <StatusBadge tone={commonStates.entries.expired.tone}>
                <Trans>Expired</Trans>
            </StatusBadge>
        );
    }
    return null;
}

function TaxBasis({ list, reach }: Readonly<{ list: VariantPriceList; reach: MarketReach }>) {
    const includesTax = taxBasis(list, reach);
    if (includesTax == null) return <Trans>Uses the Market’s tax setting</Trans>;
    return includesTax ? <Trans>Includes tax</Trans> : <Trans>Excludes tax</Trans>;
}

function PriceField({
    editor,
    index,
    reach,
    shared,
    tiered,
    compactMarket,
}: Readonly<{
    editor: VariantPriceEditor;
    index: number;
    reach: MarketReach;
    shared: boolean;
    tiered?: boolean;
    compactMarket?: string;
}>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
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
    const fieldId = `variant-price-${index}`;
    const label = percent ? t`Percentage off` : t`Price`;
    const store = editor.context.stores.data?.items.find(
        item => item.store.id === list.owner?.storeId,
    )?.store;
    const ownerCode = store?.code ?? list.code;
    const name = percent
        ? t`Percentage off for ${list.name} (${ownerCode}, ${list.currencyCode}), quantity ${minQuantity}`
        : t`Price for ${list.name} (${ownerCode}, ${list.currencyCode}), quantity ${minQuantity}`;
    const priceField = editor.priceFields.get(priceKey(row));
    const market = value != null ? estimateMarket(row, reach, editor.context.activeMarket) : undefined;
    const failed = editor.failed.get(priceKey(row));
    const inherited = row.remove && minQuantity === 1 && inheritedPrice(list, editor.rows);
    const fallback = inherited ? editor.amount(inherited) : undefined;
    const update = (remove: boolean) =>
        editor.form.setValue(`rows.${index}.remove`, remove, { shouldDirty: true, shouldValidate: true });
    const { setFocus } = editor.form;
    useEffect(() => {
        if (editing || !row.id) setFocus(`rows.${index}.value`, { shouldSelect: true });
    }, [editing, index, row.id, setFocus]);

    return (
        <div className="min-w-0 space-y-3" data-testid="variant-price-entry">
            {row.remove ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Trans>Remove at quantity {minQuantity} on update.</Trans>
                    {inherited && fallback != null && (
                        <Trans>
                            The catalog will inherit {formatCurrency(fallback, list.currencyCode)} from{' '}
                            {inherited.list.name}.
                        </Trans>
                    )}
                    <Button type="button" size="sm" variant="outline" onClick={() => update(false)}>
                        <Trans>Undo</Trans>
                    </Button>
                </div>
            ) : (
                <Field data-invalid={value === undefined || !!failed || undefined}>
                    {!tiered && <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>}
                    <div className="flex items-center gap-2">
                        {tiered && (
                            <FieldLabel className="w-20 shrink-0 tabular-nums" htmlFor={fieldId}>
                                <Trans>From {minQuantity}</Trans>
                            </FieldLabel>
                        )}
                        {!allowed || locked ? (
                            <output id={fieldId} className="text-sm font-medium tabular-nums">
                                {value == null
                                    ? t`Price missing`
                                    : percent
                                      ? t`${value}% off`
                                      : formatCurrency(value, list.currencyCode)}
                            </output>
                        ) : (
                            <Controller
                                control={editor.form.control}
                                name={`rows.${index}.value`}
                                render={({ field }) => {
                                    const input = (
                                        <InputGroup>
                                            <InputGroupInput
                                                {...field}
                                                id={fieldId}
                                                aria-label={name}
                                                aria-invalid={value === undefined || !!failed}
                                                aria-describedby={
                                                    compactMarket || market ? `${fieldId}-tax` : undefined
                                                }
                                                inputMode="decimal"
                                                className="tabular-nums"
                                                onBlur={() => {
                                                    if (value !== undefined) {
                                                        field.onChange(editor.formatValue(value, type));
                                                    }
                                                    field.onBlur();
                                                }}
                                            />
                                            <InputGroupAddon align="inline-end">
                                                {percent ? t`% off` : list.currencyCode}
                                            </InputGroupAddon>
                                        </InputGroup>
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
                                                    field.onChange(editor.formatValue(next, type)),
                                            }}
                                        >
                                            {input}
                                        </OverriddenFormComponent>
                                    );
                                }}
                            />
                        )}
                        {!allowed ? (
                            <span className="text-xs text-muted-foreground">
                                <Trans>Read only</Trans>
                            </span>
                        ) : locked ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setEditing(true)}
                            >
                                <Trans>Edit shared price</Trans>
                            </Button>
                        ) : (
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
                                    {compactMarket && (
                                        <DropdownMenuGroup>
                                            <DropdownMenuLabel>
                                                {list.owner && <OwnerLabel owner={list.owner} />} ·{' '}
                                                {compactMarket} · <Trans>Public</Trans>
                                            </DropdownMenuLabel>
                                            <DropdownMenuItem
                                                render={
                                                    <Link to="/price-lists/$id" params={{ id: list.id }} />
                                                }
                                            >
                                                {list.name}
                                            </DropdownMenuItem>
                                        </DropdownMenuGroup>
                                    )}
                                    {!displayFields && editor.customFields.some(field => !field.readonly) && (
                                        <DropdownMenuItem onClick={() => setShowFields(true)}>
                                            <Trans>Edit custom fields</Trans>
                                        </DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem
                                        variant="destructive"
                                        onClick={() =>
                                            row.id
                                                ? update(true)
                                                : editor.setRows(editor.rows.filter((_, i) => i !== index))
                                        }
                                    >
                                        {row.id ? <Trans>Remove price</Trans> : <Trans>Discard price</Trans>}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                    </div>
                    {(compactMarket || market) && (
                        <FieldDescription id={`${fieldId}-tax`}>
                            {compactMarket && <TaxBasis list={list} reach={reach} />}
                            {/* Its own line: the estimate replaces a skeleton when the tax
                                rates load, and must not rewrap the line before it. */}
                            {market && (
                                <span className="block">
                                    <VariantPriceDetail
                                        priceIncludesTax={list.pricesIncludeTax ?? market.pricesIncludeTax}
                                        price={value}
                                        currencyCode={list.currencyCode}
                                        taxCategoryId={editor.taxCategoryId}
                                    />
                                </span>
                            )}
                        </FieldDescription>
                    )}
                    {value === undefined && (
                        <FieldError>
                            {percent
                                ? t`Enter a discount above 0 and up to 100%.`
                                : t`Enter a valid amount of zero or more.`}
                        </FieldError>
                    )}
                </Field>
            )}
            {failed && (
                <FieldError>
                    <Trans>Not saved. {failed}</Trans>
                </FieldError>
            )}
            {!row.remove && displayFields && editor.customFields.length > 0 && (
                <Form {...editor.form}>
                    <CustomFieldsForm
                        entityType="PriceListEntry"
                        control={editor.form.control}
                        formPathPrefix={`rows.${index}`}
                        disabled={!allowed || locked}
                    />
                </Form>
            )}
        </div>
    );
}

function ListPrices({
    list,
    editor,
    indexes,
    audiences,
    compactMarket,
}: Readonly<{
    list: VariantPriceList;
    editor: VariantPriceEditor;
    indexes: number[];
    compactMarket?: string;
    audiences: ReturnType<typeof usePriceAudiences>;
}>) {
    const { t } = useLingui();
    const { hasPermissions, hasGlobalPermissions } = usePermissions();
    const { formatCurrency } = useLocalFormat();
    const { context, rows } = editor;
    const reach = marketReach(
        list,
        context.stores.data,
        hasGlobalPermissions(['ReadCatalog', 'ReadProduct']),
        rows,
    );
    const { names, complete } = reach;
    if (compactMarket) {
        return (
            <section data-testid="variant-price-list">
                <PriceField
                    // Keyed by row for the same reason as the rows of a list below.
                    key={`${editor.revision}:${indexes[0]}`}
                    editor={editor}
                    index={indexes[0]}
                    reach={reach}
                    shared={false}
                    compactMarket={compactMarket}
                />
            </section>
        );
    }
    const shared = !complete || names.length > 1;
    const canLink = readableList(list, context.scope) && hasPermissions(['ReadCatalog', 'ReadPriceList']);
    const entries = indexes
        .map(index => ({ row: rows[index], index }))
        .sort((a, b) => a.row.minQuantity - b.row.minQuantity);
    const first = entries.find(({ row }) => row.minQuantity === 1);
    const missing = list.isBase && !first && names.length > 0;
    const source = names.length > 0 && !first?.row.id && inheritedPrice(list, rows);
    const inherited = source ? editor.amount(source) : undefined;
    const adjustment = list.percentageAdjustment;
    const percentage = entries.some(({ row }) => row.type === 'PERCENTAGE_DISCOUNT') || adjustment != null;
    const fixed = !percentage || entries.some(({ row }) => row.type === 'FIXED_PRICE');
    const audience = list.targets.map(({ type, targetId }, index) => {
        const id = targetId ?? '';
        const value =
            type === 'customerGroup'
                ? (audiences.groups.get(id) ?? id)
                : type === 'salesChannel'
                  ? (audiences.channels.get(id) ?? id)
                  : id;
        const labels: Record<string, string> = {
            public: t`Public`,
            customerGroup: t`Customer group`,
            customer: t`Customer`,
            salesChannel: t`Sales channel`,
        };
        return (
            <Fragment key={`${type}:${id}`}>
                {index > 0 && ', '}
                {labels[type] ?? type}
                {value && <> · {value}</>}
            </Fragment>
        );
    });

    return (
        <section
            className="grid min-w-0 gap-3 @lg:grid-cols-2 @lg:gap-6 py-4 first:pt-0 last:pb-0"
            data-testid="variant-price-list"
        >
            <div className="min-w-0 space-y-1 text-sm break-words">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                    {canLink ? (
                        <TextLink render={<Link to="/price-lists/$id" params={{ id: list.id }} />}>
                            {list.name}
                        </TextLink>
                    ) : (
                        list.name
                    )}
                    <ListStatus list={list} />
                </div>
                <p className="text-foreground-secondary">
                    {list.owner && (
                        <OwnerLabel
                            owner={list.owner}
                            globalLabel={isSharedDefault(list) ? t`Shared default` : t`Global`}
                        />
                    )}{' '}
                    · {audience}
                </p>
                <p className="text-foreground-secondary">
                    {names.length ? (
                        <>
                            <Trans>Markets</Trans> · {names.join(', ')}
                        </>
                    ) : complete ? (
                        t`No matching Markets`
                    ) : (
                        t`Market coverage unknown`
                    )}
                    {!complete && (
                        <>
                            {' '}
                            · <Trans>Check list settings for exact coverage.</Trans>
                        </>
                    )}
                </p>
                <p className="text-xs text-muted-foreground">
                    {fixed && <TaxBasis list={list} reach={reach} />}
                    {fixed && percentage && ' · '}
                    {percentage && <Trans>Discounts use the base price’s tax basis</Trans>}
                </p>
                {adjustment != null && (
                    <p>
                        {adjustment < 0
                            ? t`${-adjustment}% markup across the list`
                            : t`${adjustment}% off across the list`}
                    </p>
                )}
                {!canLink && (
                    <p className="text-xs text-muted-foreground">
                        <Trans>List settings unavailable in this scope.</Trans>
                    </p>
                )}
            </div>
            <div className="min-w-0 space-y-3">
                {(missing || source) && (
                    <p className="text-sm">
                        {source && inherited != null
                            ? t`Catalog inherits ${formatCurrency(inherited, list.currencyCode)} from ${source.list.name}`
                            : t`No ${list.currencyCode} base price at quantity one`}
                    </p>
                )}
                {(missing || (adjustment != null && !first)) &&
                    (editor.canEdit(list, 1) ? (
                        <Button type="button" size="sm" variant="outline" onClick={() => editor.add(list, 1)}>
                            {adjustment != null
                                ? t`Override for this variant`
                                : source
                                  ? t`Set Store price`
                                  : t`Add price`}
                        </Button>
                    ) : (
                        <span className="text-sm text-muted-foreground">
                            <Trans>Read only</Trans>
                        </span>
                    ))}
                {entries.map(({ row, index }) => (
                    <PriceField
                        // The form fields of a price are named by its row. A price whose row changes,
                        // as when a refetch inserts a price before it, gets new fields: renaming a
                        // field unregisters its old name and deletes the amount of the price now there.
                        key={`${editor.revision}:${index}:${priceKey(row)}`}
                        editor={editor}
                        index={index}
                        reach={reach}
                        shared={shared}
                        tiered={entries.length > 1 || row.minQuantity > 1}
                    />
                ))}
            </div>
        </section>
    );
}

// Show the short form only for an unambiguous, stored price in the current Store.
function singleMarket(editor: VariantPriceEditor, list: VariantPriceList) {
    const { context, rows, access } = editor;
    const storeId = list.owner?.storeId;
    if (
        !storeId ||
        !list.isBase ||
        !list.enabled ||
        list.validFrom ||
        list.validUntil ||
        list.percentageAdjustment != null ||
        list.marketIds.length ||
        list.targets.length !== 1 ||
        list.targets[0].type !== 'public' ||
        !editor.canEdit(list, 1) ||
        !readableList(list, context.scope) ||
        !(
            context.scope?.storeId === storeId ||
            (access.product?.kind === 'STORE' && access.product.storeId === storeId)
        ) ||
        rows.length !== 1 ||
        !rows[0].id ||
        rows[0].remove ||
        rows[0].minQuantity !== 1 ||
        rows[0].type !== 'FIXED_PRICE'
    )
        return;
    const { names, complete } = marketReach(list, context.stores.data, false);
    return complete && names.length === 1 ? names[0] : undefined;
}

export function VariantPriceLists({ editor }: Readonly<{ editor: VariantPriceEditor }>) {
    const { t } = useLingui();
    const { hasPermissions } = usePermissions();
    const { entries, canReadLists } = editor.context;
    const options = usePriceOptions(editor.context);
    const audiences = usePriceAudiences(
        editor.context,
        editor.changedScope
            ? []
            : [...editor.rows.map(row => row.list), ...options.lists].filter(list =>
                  readableList(list, editor.context.scope),
              ),
    );
    if (editor.changedScope && editor.isDirty) {
        return (
            <ErrorState size="sm" title={t`Return to the previous scope to finish your price changes.`}>
                <Button type="button" variant="outline" onClick={editor.cancel}>
                    <Trans>Discard price changes</Trans>
                </Button>
            </ErrorState>
        );
    }
    if (entries.isError && !entries.data) {
        return (
            <ErrorState
                size="sm"
                icon={<TriangleAlert />}
                title={t`Could not load prices`}
                onRetry={() => void entries.refetch()}
            />
        );
    }
    if (editor.changedScope || entries.isLoading) return <LoadingState variant="spinner" />;
    const listed = new Set(
        editor.context.stores.data?.items.filter(item => item.status === 'LISTED').map(item => item.store.id),
    );
    const byId = new Map(
        options.lists
            .filter(
                list =>
                    canPriceProduct(list, editor.access.product, editor.context.stores.data) &&
                    (list.isBase
                        ? needsBasePrice(list, editor.context.stores.data)
                        : list.owner?.kind !== 'STORE' || listed.has(list.owner.storeId!)),
            )
            .map(list => [list.id, list]),
    );
    const indexes = new Map<string, number[]>();
    editor.rows.forEach(({ list }, index) => {
        byId.set(list.id, list);
        const group = indexes.get(list.id) ?? [];
        group.push(index);
        indexes.set(list.id, group);
    });
    const lists = [...byId.values()].sort(comparePrices);
    const multipleCurrencies = new Set(lists.map(list => list.currencyCode)).size > 1;
    const compactMarket =
        lists.length === 1 &&
        canReadLists &&
        hasPermissions(['ReadCatalog', 'ReadPriceList']) &&
        entries.data?.length === 1 &&
        !entries.isError &&
        !editor.context.stores.isError &&
        options.isSuccess &&
        !options.hasNextPage
            ? singleMarket(editor, lists[0])
            : undefined;
    const canAdd = canReadLists && (editor.access.updateLists || editor.access.updateProducts);

    return (
        <fieldset
            id="variant-price-lists"
            data-testid="variant-price-lists"
            className={compactMarket ? 'min-w-0 space-y-4' : 'col-span-full min-w-0 space-y-4'}
            disabled={editor.saving}
        >
            {!lists.length && !options.isLoading && (
                <EmptyState
                    size="sm"
                    icon={<Tags />}
                    title={t`This variant has no prices in any price list.`}
                />
            )}
            <div className="divide-y">
                {lists.map((list, i) => (
                    <div key={list.id} className="py-4 first:pt-0 last:pb-0">
                        {multipleCurrencies && lists[i - 1]?.currencyCode !== list.currencyCode && (
                            <h4 className="mb-3 text-style-card-title">{list.currencyCode}</h4>
                        )}
                        <ListPrices
                            list={list}
                            editor={editor}
                            indexes={indexes.get(list.id) ?? []}
                            audiences={audiences}
                            compactMarket={compactMarket}
                        />
                    </div>
                ))}
            </div>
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
            <div className="flex flex-wrap items-center gap-2">
                {canAdd && <AddVariantPrice editor={editor} />}
                <SetMarketPrice editor={editor} />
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
        </fieldset>
    );
}
