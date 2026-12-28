import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { CardTable } from '@/vdb/components/ui/card.js';
import { Field, FieldDescription, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { DetailFormGrid } from '@/vdb/framework/layout-engine/page-layout.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useWatch, type UseFormReturn } from 'react-hook-form';

import { stockLocationsQueryDocument } from '../product-variants.graphql.js';
import type { StockLevelInput } from '../utils/stock-levels.js';
import type { TrackInventorySetting } from '../utils/stock-settings.js';
import { MAX_PLAIN_ROWS } from '../utils/store-rows.js';
import {
    getSaleableByStore,
    getSaleableRange,
    getSharedValue,
    groupStoresByValue,
    tracksVariant,
    type StockStore,
    type StoreValue,
} from '../utils/store-stock.js';

import { AddStockLocationDropdown } from './add-stock-location-dropdown.js';
import { useStockLocationStores } from './use-stock-location-stores.js';

interface SavedStockLevel {
    stockAllocated: number;
    trackInventory?: TrackInventorySetting;
    stockLocation: { id: string; name: string };
}

export interface VariantStockProps {
    /** The form of the variant, with `trackInventory`, the threshold fields and `stockLevels`. */
    form: UseFormReturn<any>;
    savedStockLevels?: SavedStockLevel[];
    stockReserved: number;
    /** The Stores that have the variant, whose settings it takes when it has none of its own. */
    stores: StockStore[];
    storesLoading: boolean;
    /** The role cannot change the settings of the variant. The stock levels have no such limit. */
    isReadOnly: boolean;
}

/**
 * The stock of the variant: a row per stock location, and the settings that decide how much of it
 * can be sold. The settings belong to the variant. One it leaves to the Store can differ per Store,
 * so the saleable stock then names the Stores.
 */
export function VariantStock({
    form,
    savedStockLevels = [],
    stockReserved,
    stores,
    storesLoading,
    isReadOnly,
}: Readonly<VariantStockProps>) {
    const { t } = useLingui();
    const [trackInventory, useStoreOutOfStockThreshold, outOfStockThreshold] = useWatch({
        control: form.control,
        name: ['trackInventory', 'useStoreOutOfStockThreshold', 'outOfStockThreshold'],
    });
    const settings = {
        trackInventory: (trackInventory ?? 'INHERIT') as TrackInventorySetting,
        useStoreOutOfStockThreshold: !!useStoreOutOfStockThreshold,
        outOfStockThreshold,
    };

    // Until the Stores load, an inherited value shows as a skeleton in its place, not as a shorter
    // label that then grows.
    const withPendingStoreValue = (label: string) =>
        storesLoading ? (
            <>
                {label} <Skeleton className="inline-block h-[0.8lh] w-24 align-middle" aria-hidden="true" />
                <span className="sr-only">{t`Loading…`}</span>
            </>
        ) : (
            label
        );
    const severalStores = stores.length > 1;
    const storeTracks = getSharedValue(stores, store => store.trackInventory);
    const inheritTrackInventoryLabel =
        storeTracks === undefined
            ? severalStores
                ? t`Inherit from Store (differs by Store)`
                : withPendingStoreValue(t`Inherit from Store`)
            : storeTracks
              ? t`Inherit from Store (Track)`
              : t`Inherit from Store (Do not track)`;
    // A stock level set to "inherit" takes the variant's setting, which may itself come from the
    // Store.
    const variantTracks =
        settings.trackInventory === 'INHERIT'
            ? getSharedValue(stores, store => tracksVariant(settings, store))
            : settings.trackInventory === 'TRUE';
    const inheritStockLevelLabel =
        variantTracks === undefined
            ? severalStores
                ? t`Inherit from variant (differs by Store)`
                : withPendingStoreValue(t`Inherit from variant`)
            : variantTracks
              ? t`Inherit from variant (Track)`
              : t`Inherit from variant (Do not track)`;

    return (
        <div className="space-y-6">
            <StockLevels
                form={form}
                savedStockLevels={savedStockLevels}
                settings={settings}
                stores={stores}
                storesLoading={storesLoading}
                inheritLabel={inheritStockLevelLabel}
            />
            {/* The grid leaves room for a next one, which the end of the card does not need. */}
            <div className="-mb-6">
                <DetailFormGrid>
                    <FormFieldWrapper
                        control={form.control}
                        name="trackInventory"
                        label={<Trans>Track inventory</Trans>}
                        renderFormControl={false}
                        render={({ field }) => (
                            <TrackingSelect
                                id="field-trackInventory"
                                value={field.value}
                                onChange={field.onChange}
                                inheritLabel={inheritTrackInventoryLabel}
                                disabled={isReadOnly}
                            />
                        )}
                    />
                    <ThresholdField
                        form={form}
                        stores={stores}
                        withPendingStoreValue={withPendingStoreValue}
                        disabled={isReadOnly}
                    />
                    {stockReserved > 0 && (
                        <Field>
                            <FieldLabel>
                                <Trans>Reserved</Trans>
                            </FieldLabel>
                            <div className="pt-1.5 text-sm">{stockReserved}</div>
                            <FieldDescription>
                                <Trans>
                                    Units which carts and other holds reserve until they expire, at no
                                    particular stock location.
                                </Trans>
                            </FieldDescription>
                        </Field>
                    )}
                </DetailFormGrid>
            </div>
        </div>
    );
}

function TrackingSelect({
    value,
    onChange,
    inheritLabel,
    ...trigger
}: Readonly<{
    value: TrackInventorySetting | null | undefined;
    onChange: (value: TrackInventorySetting) => void;
    inheritLabel: ReactNode;
    id?: string;
    className?: string;
    disabled?: boolean;
    'aria-label'?: string;
}>) {
    const { t } = useLingui();
    const items = { INHERIT: inheritLabel, TRUE: t`Track`, FALSE: t`Do not track` };
    const { disabled, ...triggerProps } = trigger;
    return (
        <Select
            items={items}
            value={value ?? 'INHERIT'}
            onValueChange={next => {
                if (next) {
                    onChange(next);
                }
            }}
            disabled={disabled}
        >
            <SelectTrigger {...triggerProps}>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {Object.entries(items).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                        {label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

/**
 * One field for the threshold: the select chooses the Store's value or the variant's own
 * (useStoreOutOfStockThreshold), and "Custom" shows the variant's own value (outOfStockThreshold)
 * beside it.
 */
function ThresholdField({
    form,
    stores,
    withPendingStoreValue,
    disabled,
}: Readonly<{
    form: UseFormReturn<any>;
    stores: StockStore[];
    withPendingStoreValue: (label: string) => ReactNode;
    disabled: boolean;
}>) {
    const { t } = useLingui();
    const defaults = groupStoresByValue(stores, store => store.outOfStockThreshold);
    const storeThreshold = defaults[0]?.value;
    const storeLabel =
        defaults.length > 1
            ? t`Store defaults`
            : storeThreshold == null
              ? withPendingStoreValue(t`Store default`)
              : t`Store default (${storeThreshold})`;
    return (
        <FormFieldWrapper
            control={form.control}
            name="useStoreOutOfStockThreshold"
            label={<Trans>Out-of-stock threshold</Trans>}
            description={
                <>
                    <Trans>Negative values allow backorders.</Trans>
                    {defaults.length > 1 && (
                        <>
                            {' '}
                            <StoreDefaults stores={stores} />
                        </>
                    )}
                </>
            }
            renderFormControl={false}
            render={({ field }) => (
                <div className="flex gap-2">
                    <Select
                        items={{ STORE: storeLabel, CUSTOM: t`Custom` }}
                        onValueChange={val => {
                            if (val) {
                                field.onChange(val === 'STORE');
                            }
                        }}
                        value={field.value ? 'STORE' : 'CUSTOM'}
                        disabled={disabled}
                    >
                        <SelectTrigger id="field-useStoreOutOfStockThreshold" className="min-w-0 flex-1">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="STORE">{storeLabel}</SelectItem>
                            <SelectItem value="CUSTOM">
                                <Trans>Custom</Trans>
                            </SelectItem>
                        </SelectContent>
                    </Select>
                    {!field.value && (
                        <div className="w-28 shrink-0">
                            <FormFieldWrapper
                                control={form.control}
                                name="outOfStockThreshold"
                                render={({ field: { onChange, value, ...thresholdField } }) => (
                                    <Input
                                        {...thresholdField}
                                        type="number"
                                        aria-label={t`Custom out-of-stock threshold`}
                                        disabled={disabled}
                                        value={value ?? ''}
                                        onChange={event => onChange(toNumber(event.target.valueAsNumber))}
                                    />
                                )}
                            />
                        </div>
                    )}
                </div>
            )}
        />
    );
}

/** The threshold of each Store, or how far they are apart when there are too many to name. */
function StoreDefaults({ stores }: Readonly<{ stores: StockStore[] }>) {
    const storeCodeLabel = useStoreCodeLabel();
    if (stores.length > MAX_PLAIN_ROWS) {
        const thresholds = stores.map(store => store.outOfStockThreshold);
        const lowest = Math.min(...thresholds);
        const highest = Math.max(...thresholds);
        return (
            <Trans>
                Store defaults: {lowest} to {highest}.
            </Trans>
        );
    }
    const defaults = stores
        .map(store => `${storeCodeLabel(store.code)} ${store.outOfStockThreshold}`)
        .join(' · ');
    return <Trans>Store defaults: {defaults}</Trans>;
}

interface StockLevelsProps extends Pick<VariantStockProps, 'form' | 'stores' | 'storesLoading'> {
    savedStockLevels: SavedStockLevel[];
    settings: Parameters<typeof getSaleableByStore>[1];
    inheritLabel: ReactNode;
}

function StockLevels({
    form,
    savedStockLevels,
    settings,
    stores,
    storesLoading,
    inheritLabel,
}: Readonly<StockLevelsProps>) {
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const localQueryKey = useLocalScope()?.queryKey;
    const { data } = useQuery({
        queryKey: ['stockLocations', localQueryKey],
        queryFn: () => scopedApi.query(stockLocationsQueryDocument, {}),
    });
    const stockLocations = data?.stockLocations.items ?? [];
    const stockLevels: StockLevelInput[] = useWatch({ control: form.control, name: 'stockLevels' }) ?? [];
    // The Stores of a location only matter when its saleable stock is not the same in all of them.
    const differs =
        (settings.useStoreOutOfStockThreshold &&
            getSharedValue(stores, store => store.outOfStockThreshold) === undefined) ||
        (settings.trackInventory === 'INHERIT' &&
            getSharedValue(stores, store => store.trackInventory) === undefined);
    const locationStores = useStockLocationStores(
        stores,
        differs && stores.length > 1 && stores.length <= MAX_PLAIN_ROWS,
    );
    const rows = stockLevels.map((level, index) => {
        const saved = savedStockLevels.find(
            ({ stockLocation }) => stockLocation.id === level.stockLocationId,
        );
        const stockAllocated = saved?.stockAllocated ?? 0;
        const saleable = getSaleableByStore(
            { ...level, stockAllocated, trackInventory: level.trackInventory ?? 'INHERIT' },
            settings,
            locationStores.getStores(level.stockLocationId),
        );
        return {
            id: level.stockLocationId,
            index,
            // The saved row carries its location name, so the column does not change width when the
            // stock locations load. A row added on this page is not saved yet and takes the name
            // from that list.
            name:
                saved?.stockLocation.name ??
                stockLocations.find(({ id }) => id === level.stockLocationId)?.name ??
                '',
            stockAllocated,
            saleable,
            // Also when it only was so in the saved variant, so that the column of the select stays
            // while the operator changes it.
            ownTracking: [level, saved].some(item => (item?.trackInventory ?? 'INHERIT') !== 'INHERIT'),
            unusual:
                !saved ||
                (level.trackInventory ?? 'INHERIT') !== 'INHERIT' ||
                saleable.some(({ value }) => value != null && value <= 0),
        };
    });

    const [showAll, setShowAll] = useState(false);
    const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
    const collapses = rows.length > MAX_PLAIN_ROWS && !showAll;
    const unusual = rows.filter(row => row.unusual);
    const first = [
        ...unusual,
        ...rows.filter(row => !row.unusual).slice(0, Math.max(0, MAX_PLAIN_ROWS - unusual.length)),
    ];
    // A row that was shown stays while the operator types in it, also when it is no longer unusual.
    if (collapses && !storesLoading && first.some(({ id }) => !shown.has(id))) {
        setShown(new Set([...shown, ...first.map(({ id }) => id)]));
    }
    const visible = collapses ? rows.filter(({ id }) => shown.has(id)) : rows;

    // With one location, the tracking of the variant already says it all.
    const showsTracking = rows.length > 1 || rows.some(row => row.ownTracking);

    const usedIds = stockLevels.map(level => level.stockLocationId);
    const canAdd = stockLocations.some(({ id }) => !usedIds.includes(id));
    if (!rows.length && !canAdd) {
        return null;
    }
    const add = (stockLocationId: string) =>
        form.setValue(
            'stockLevels',
            [...stockLevels, { stockLocationId, stockOnHand: 0, trackInventory: 'INHERIT' }],
            { shouldDirty: true, shouldValidate: true },
        );
    return (
        <div className="space-y-2">
            {rows.length > 0 && (
                <div className="-ms-(--card-ps) -me-(--card-px)">
                    <CardTable className="my-0">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>
                                        <Trans>Location</Trans>
                                    </TableHead>
                                    <TableHead className="w-28 text-end">
                                        <Trans>On hand</Trans>
                                    </TableHead>
                                    <TableHead className="w-24 text-end">
                                        <Trans>Allocated</Trans>
                                    </TableHead>
                                    <TableHead className="w-28 text-end">
                                        <Trans>Saleable</Trans>
                                    </TableHead>
                                    {showsTracking && (
                                        <TableHead>
                                            <Trans>Tracking</Trans>
                                        </TableHead>
                                    )}
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {visible.map(({ id, index, name, stockAllocated, saleable }) => (
                                    <TableRow key={id}>
                                        <TableCell className="font-medium">{name}</TableCell>
                                        <TableCell>
                                            <FormFieldWrapper
                                                control={form.control}
                                                name={`stockLevels.${index}.stockOnHand`}
                                                render={({ field: { onChange, value, ...field } }) => (
                                                    <Input
                                                        {...field}
                                                        type="number"
                                                        className="min-w-20 text-end tabular-nums"
                                                        aria-label={t`On hand at ${name}`}
                                                        value={value ?? ''}
                                                        onChange={event =>
                                                            onChange(toNumber(event.target.valueAsNumber))
                                                        }
                                                    />
                                                )}
                                            />
                                        </TableCell>
                                        <TableCell className="text-end tabular-nums">
                                            {stockAllocated}
                                        </TableCell>
                                        <TableCell className="text-end tabular-nums">
                                            <SaleableStock
                                                saleable={saleable}
                                                isLoading={storesLoading || locationStores.isLoading}
                                                unused={stores.length > 0}
                                            />
                                        </TableCell>
                                        {showsTracking && (
                                            <TableCell>
                                                <FormFieldWrapper
                                                    control={form.control}
                                                    name={`stockLevels.${index}.trackInventory`}
                                                    renderFormControl={false}
                                                    render={({ field }) => (
                                                        // A fixed width, so the columns do not move when the
                                                        // inherited value loads. The wrapper keeps the Field
                                                        // from stretching the select.
                                                        <div>
                                                            <TrackingSelect
                                                                value={field.value}
                                                                onChange={field.onChange}
                                                                inheritLabel={inheritLabel}
                                                                className="w-56"
                                                                aria-label={t`Tracking at ${name}`}
                                                            />
                                                        </div>
                                                    )}
                                                />
                                            </TableCell>
                                        )}
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </CardTable>
                </div>
            )}
            <div className="-ms-2.5 flex flex-wrap items-center gap-2">
                <AddStockLocationDropdown
                    availableStockLocations={stockLocations}
                    usedStockLocationIds={usedIds}
                    onStockLocationSelect={add}
                />
                {visible.length < rows.length && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setShowAll(true)}>
                        <Plural value={rows.length} one="Show # location" other="Show all # locations" />
                    </Button>
                )}
            </div>
        </div>
    );
}

/** What can still be sold from a location, with the Stores that get another number than the rest. */
function SaleableStock({
    saleable,
    isLoading,
    unused,
}: Readonly<{
    saleable: Array<StoreValue<number | null | undefined>>;
    isLoading: boolean;
    /** No value means that no Store sells from the location, and not that the Stores are unknown. */
    unused: boolean;
}>) {
    const { t } = useLingui();
    const storeCodeLabel = useStoreCodeLabel();
    if (isLoading) {
        return (
            <>
                <Skeleton className="ms-auto h-[0.8lh] w-8" aria-hidden="true" />
                <span className="sr-only">{t`Loading…`}</span>
            </>
        );
    }
    const [main, ...others] = saleable;
    if (!main) {
        return <NoNumber label={unused ? t`No Store sells from here` : t`Unknown`} />;
    }
    const storeCount = saleable.reduce((count, { stores }) => count + stores.length, 0);
    if (others.length && storeCount > MAX_PLAIN_ROWS) {
        const range = getSaleableRange(saleable);
        return (
            <>
                {!range ? (
                    // Without a number, the groups are the Stores without a limit and the unknown ones
                    <NoNumber label={t`Unknown`} />
                ) : range.lowest === range.highest ? (
                    range.lowest
                ) : (
                    `${range.lowest}–${range.highest}`
                )}
                <p className="text-xs whitespace-normal text-muted-foreground">
                    <Trans>depends on the Store</Trans>
                </p>
            </>
        );
    }
    return (
        <>
            {main.value == null ? (
                <NoNumber label={main.value === null ? t`Not tracked` : t`Unknown`} />
            ) : (
                main.value
            )}
            {others.map(({ value, stores }) => (
                <p key={String(value)} className="text-xs whitespace-normal text-muted-foreground">
                    {stores.map(store => storeCodeLabel(store.code)).join(', ')}:{' '}
                    {value === undefined ? t`Unknown` : (value ?? t`not tracked`)}
                </p>
            ))}
        </>
    );
}

function NoNumber({ label }: Readonly<{ label: string }>) {
    return (
        <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">{label}</span>
        </>
    );
}

/** An empty number input is null in the form, not NaN. */
function toNumber(value: number) {
    return Number.isNaN(value) ? null : value;
}
