import { formatMoneyInputValue } from '@/vdb/components/data-input/money-input-utils.js';
import { getOperationVariablesFields } from '@/vdb/framework/document-introspection/get-document-structure.js';
import {
    createFormSchemaFromFields,
    getDefaultValuesFromFields,
} from '@/vdb/framework/form-engine/form-schema-tools.js';
import {
    deepEqual,
    pickChangedCustomFields,
    transformRelationFields,
} from '@/vdb/framework/form-engine/utils.js';
import { api, WITHOUT_SCOPE_HEADERS } from '@/vdb/graphql/api.js';
import type { VariablesOf } from '@/vdb/graphql/graphql.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { removeReadonlyAndLocalizedCustomFields } from '@/vdb/lib/utils.js';
import { z, zodResolver } from '@/vdb/lib/zod.js';
import { getScopeHeaders, getScopeKey } from '@/vdb/utils/scope.js';
import { useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { uiConfig } from 'virtual:vendure-ui-config';

import { savePriceListEntryChangesDocument } from '../../routes/_authenticated/_price-lists/price-lists.graphql.js';
import { updateProductVariantDocument } from '../../routes/_authenticated/_product-variants/product-variants.graphql.js';

import { expectation, isStaleFailure } from './market-price/market-price.js';
import { MAX_ENTRY_CHANGES, type PriceListOwner } from './price-list-input.js';
import { priceListEntriesQueryKey } from './use-price-list-entries.js';
import {
    useVariantPriceLists,
    variantPriceListEntriesQueryKey,
    type VariantPriceEntry,
    type VariantPriceList,
} from './use-variant-price-lists.js';
import {
    allowsPercentage,
    rowAmount,
    PRICE_LIST_PERMISSIONS,
    priceKey,
    priceTarget,
    priceValue,
    readOf,
    rebaseDraft,
    validQuantity,
    variantPriceFields,
    type PriceRow,
} from './variant-prices.js';

type PriceTarget = NonNullable<ReturnType<typeof priceTarget>>;

/**
 * The fields of the entry which an upsert change writes. Throws if the save document's input has
 * no such entry, so that its custom fields cannot drop out of the form without notice.
 */
function entryInputFields() {
    const upserts = getOperationVariablesFields(savePriceListEntryChangesDocument, 'input').find(
        field => field.name === 'upserts',
    );
    const entry = upserts?.typeInfo?.find(field => field.name === 'entry');
    if (!entry?.typeInfo) {
        throw new Error('PriceListEntryChangesInput has no upserts.entry input');
    }
    return entry.typeInfo;
}

export function useVariantPriceEditor(
    id: string | undefined,
    product: PriceListOwner | null | undefined,
    detail: { prices?: readonly { currencyCode: string }[]; taxCategoryId?: string } = {},
) {
    const { t } = useLingui();
    const context = useVariantPriceLists(id);
    const { hasGlobalPermissions, hasPermissions } = usePermissions();
    const productPermissions = ['UpdateCatalog', 'UpdateProduct'];
    const access = {
        product,
        scope: context.scope,
        globalLists: hasGlobalPermissions(PRICE_LIST_PERMISSIONS),
        updateLists: hasPermissions(PRICE_LIST_PERMISSIONS),
        globalProducts: hasGlobalPermissions(productPermissions),
        updateProducts: hasPermissions(productPermissions),
    };
    const queryClient = useQueryClient();
    const { formatCurrency } = useLocalFormat();
    const precision = useServerConfig()?.moneyStrategyPrecision ?? 2;
    const customFields = useCustomFieldConfig('PriceListEntry');
    const fields = useMemo(entryInputFields, []);
    const schema = useMemo(() => {
        const custom = createFormSchemaFromFields(
            fields.filter(field => field.name === 'customFields'),
            customFields,
        );
        const row = z.custom<PriceRow>().superRefine((price, ctx) => {
            if (price.remove) return;
            const result = custom.safeParse(price);
            if (!result.success) {
                result.error.issues.forEach(issue => ctx.addIssue(issue));
            }
        });
        return z.object({ rows: z.array(row) });
    }, [fields, customFields]);
    const toRows = useCallback(
        (entries: VariantPriceEntry[]) =>
            entries.flatMap(entry =>
                entry.priceList
                    ? [
                          {
                              list: entry.priceList,
                              id: entry.id,
                              minQuantity: entry.minQuantity,
                              type: entry.type,
                              value: priceValue(entry, precision),
                              customFields: transformRelationFields(fields, entry).customFields ?? {},
                              remove: false,
                              read: readOf(entry),
                          },
                      ]
                    : [],
            ),
        [fields, precision],
    );
    const { data } = context.entries;
    const identity = JSON.stringify([
        id,
        ...context.listKey,
        access.globalLists ? null : getScopeKey(context.scope),
    ]);
    // The variant page waits for the prices before it draws. Start from them, so the first
    // frame shows the prices rather than a loading state that the next frame replaces.
    const [initial] = useState(() => (data ? toRows(data) : []));
    const [loaded, setLoaded] = useState(() => (data ? identity : ''));
    const form = useForm<{ rows: PriceRow[] }>({
        defaultValues: { rows: initial },
        mode: 'onChange',
        resolver: zodResolver(schema, undefined, { raw: true }),
    });
    const rows = useWatch({ control: form.control, name: 'rows' });
    const { isDirty, isValid } = form.formState;
    const [revision, setRevision] = useState(0);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(new Map<string, string>());
    const original = useRef<PriceRow[]>(initial);

    // A scope change invalidates every active query. Never put the old role's drafts into
    // the new role's form, or replace unsaved changes with a background refetch.
    useEffect(() => {
        if (!data || isDirty || saving || context.entries.isRefetchError) {
            return;
        }
        original.current = toRows(data);
        form.reset({ rows: original.current });
        setLoaded(identity);
        setFailed(previous => (previous.size ? new Map() : previous));
    }, [data, form, identity, isDirty, saving, toRows, context.entries.isRefetchError]);

    const changedScope = loaded !== identity;
    // ProductVariant.prices is read in the active scope: the product owner's prices in a
    // global one, else the scope's own base prices.
    const priceFields = variantPriceFields(
        rows,
        detail.prices,
        context.scopeLoading ? undefined : context.isGlobal ? product : context.scope,
    );
    const amount = (row: PriceRow) => rowAmount(row, precision);
    const formatValue = (value: number | null, type: PriceRow['type']) =>
        value == null ? '' : type === 'FIXED_PRICE' ? formatMoneyInputValue(value, precision) : String(value);
    const canEdit = (list: VariantPriceList, quantity: number) => !!priceTarget(list, quantity, access);
    const valid =
        !isDirty || (!changedScope && isValid && rows.every(row => row.remove || amount(row) !== undefined));
    const setRows = (next: PriceRow[]) =>
        form.setValue('rows', next, { shouldDirty: true, shouldValidate: true });

    const hasTier = (list: VariantPriceList, quantity: number) =>
        rows.some(row => row.list.id === list.id && row.minQuantity === quantity);
    const canAdd = (list: VariantPriceList, quantity: number, type: PriceRow['type'] = 'FIXED_PRICE') =>
        validQuantity(quantity) &&
        (type === 'FIXED_PRICE' || allowsPercentage(list)) &&
        !hasTier(list, quantity) &&
        canEdit(list, quantity);

    function add(list: VariantPriceList, minQuantity: number, type: PriceRow['type'] = 'FIXED_PRICE') {
        if (!canAdd(list, minQuantity, type)) {
            return false;
        }
        const defaults = getDefaultValuesFromFields(fields, undefined, customFields);
        setRows([...rows, { list, minQuantity, type, value: '', customFields: defaults.customFields ?? {} }]);
        return true;
    }

    function cancel() {
        setRevision(value => value + 1);
        form.reset();
        setFailed(new Map());
    }

    /** A stored price as the operator reads it. */
    function describe(row: PriceRow) {
        const value = row.read?.type === 'PERCENTAGE_DISCOUNT' ? row.read.percentage : row.read?.price;
        if (value == null) return row.value;
        return row.read?.type === 'PERCENTAGE_DISCOUNT'
            ? t`${value}% off`
            : formatCurrency(value, row.list.currencyCode);
    }

    async function save(variantDirty: boolean) {
        if (!isDirty) {
            return true;
        }
        if (!id || saving || !valid || !(await form.trigger())) {
            return false;
        }
        setSaving(true);
        const before = new Map(original.current.map(row => [priceKey(row), row]));
        const changes = rows.filter(row => !deepEqual(row, before.get(priceKey(row))));
        // One request per write scope. Every price list change goes into one
        // savePriceListEntryChanges, which saves all of them or none. A price this role may only
        // set through the variant goes into one variant mutation per owner.
        const requests = new Map<string, { target?: PriceTarget; rows: PriceRow[] }>();
        for (const row of changes) {
            const target = priceTarget(row.list, row.minQuantity, access);
            const key = target ? JSON.stringify([target.kind, target.scope]) : `denied:${priceKey(row)}`;
            const request = requests.get(key) ?? { target, rows: [] };
            request.rows.push(row);
            requests.set(key, request);
        }
        const entryInput = (row: PriceRow) => {
            const value = amount(row);
            const changed = pickChangedCustomFields(
                row.customFields,
                before.get(priceKey(row))?.customFields,
            );
            return {
                productVariantId: id,
                minQuantity: row.minQuantity,
                type: row.type,
                ...(row.type === 'FIXED_PRICE' ? { price: value } : { percentage: value }),
                ...(changed
                    ? removeReadonlyAndLocalizedCustomFields({ customFields: changed }, customFields)
                    : {}),
            };
        };
        const errors = new Map<string, string>();
        const saved = new Map(before);
        let stale = false;
        try {
            for (const { target, rows: group } of requests.values()) {
                try {
                    if (!target) {
                        throw new Error(t`Access denied`);
                    }
                    const headers =
                        target.scope.kind === 'GLOBAL'
                            ? WITHOUT_SCOPE_HEADERS
                            : getScopeHeaders(target.scope, uiConfig.api);
                    if (target.kind === 'variant') {
                        const prices = group.map(row => {
                            const entry = row.remove ? before.get(priceKey(row))! : row;
                            return {
                                currencyCode: row.list.currencyCode,
                                price: amount(entry)!,
                                delete: !!row.remove,
                                customFields: entryInput(row).customFields,
                            };
                        });
                        await api.mutate(updateProductVariantDocument, { input: { id, prices } }, headers);
                        for (const row of group) {
                            if (row.remove) saved.delete(priceKey(row));
                            else saved.set(priceKey(row), row);
                        }
                        continue;
                    }
                    // The server saves all of these or none, and takes at most MAX_ENTRY_CHANGES.
                    if (group.length > MAX_ENTRY_CHANGES) {
                        const max = MAX_ENTRY_CHANGES;
                        const count = group.length;
                        throw new Error(
                            t`Update can save at most ${max} prices at once, and you changed ${count}. Undo some changes, save, then make them again.`,
                        );
                    }
                    const upserts = group.filter(row => !row.remove);
                    const removals = group.filter(row => row.remove);
                    const expected = (row: PriceRow) => expectation(before.get(priceKey(row))?.read);
                    // Typed here, as in the Market price editor: the mutation's types are not
                    // inferred from the literal.
                    const input: VariablesOf<typeof savePriceListEntryChangesDocument>['input'] = {
                        upserts: upserts.map(row => ({
                            priceListId: row.list.id,
                            entry: entryInput(row),
                            expected: expected(row),
                        })),
                        removals: removals.map(row => ({
                            priceListId: row.list.id,
                            productVariantId: id,
                            minQuantity: row.minQuantity,
                            expected: expected(row),
                        })),
                    };
                    const { savePriceListEntryChanges: result } = await api.mutate(
                        savePriceListEntryChangesDocument,
                        { input },
                        headers,
                    );
                    if (!result.saved) {
                        // Nothing was saved. Name the problem of each failed price, and keep the
                        // others as drafts too.
                        for (const row of group) {
                            errors.set(priceKey(row), t`Another price in this save failed.`);
                        }
                        for (const failure of result.failures) {
                            const row = (failure.kind === 'UPSERT' ? upserts : removals)[failure.index];
                            if (row) errors.set(priceKey(row), failure.message);
                        }
                        stale ||= result.failures.some(isStaleFailure);
                        continue;
                    }
                    if (result.entries.length !== upserts.length) {
                        throw new Error(t`The server did not confirm every price.`);
                    }
                    result.entries.forEach((entry, index) => {
                        saved.set(priceKey(upserts[index]), {
                            ...upserts[index],
                            id: entry.id,
                            read: readOf(entry),
                        });
                    });
                    for (const row of removals) {
                        saved.delete(priceKey(row));
                    }
                    for (const listId of new Set(group.map(row => row.list.id))) {
                        void queryClient.invalidateQueries({ queryKey: priceListEntriesQueryKey(listId) });
                    }
                } catch (error) {
                    for (const row of group) {
                        errors.set(
                            priceKey(row),
                            error instanceof Error ? error.message : t`Failed to save the price`,
                        );
                    }
                }
            }
            let baseline = [...saved.values()];
            let unsaved = changes.filter(row => errors.has(priceKey(row)));
            // A price someone else changed since it was read fails again on every retry. Read the
            // prices again and put the drafts over what is stored now, so Update retries against it.
            const refetched = stale ? await context.entries.refetch() : undefined;
            if (refetched?.isSuccess) {
                baseline = toRows(refetched.data);
                const stored = new Map(baseline.map(row => [priceKey(row), row]));
                unsaved = unsaved.flatMap(draft => {
                    const key = priceKey(draft);
                    const now = stored.get(key);
                    const next = rebaseDraft(draft, before.get(key), now);
                    if (!next || deepEqual(next, now)) {
                        errors.delete(key);
                        return [];
                    }
                    if (!deepEqual(before.get(key)?.read, now?.read)) {
                        const stored = now && describe(now);
                        errors.set(
                            key,
                            stored
                                ? t`Someone else set it to ${stored} while you were editing. Update saves your change.`
                                : t`Someone else removed it while you were editing. Update saves your change.`,
                        );
                    }
                    return [next];
                });
            }
            // The baseline is what is stored: the confirmed writes, or the prices read again.
            // Restore failed drafts over it so Cancel and a second Update cannot undo or repeat a
            // saved price.
            original.current = baseline;
            form.reset({ rows: original.current });
            setFailed(errors);
            if (!errors.size) setRevision(value => value + 1);
            if (errors.size) {
                const drafts = new Map(baseline.map(row => [priceKey(row), row]));
                for (const row of unsaved) drafts.set(priceKey(row), row);
                form.reset({ rows: [...drafts.values()] }, { keepDefaultValues: true });
                toast.error(
                    variantDirty
                        ? t`Some prices and the variant changes are unsaved.`
                        : t`Some prices are unsaved.`,
                    {
                        description: unsaved
                            .map(
                                row =>
                                    t`${row.list.name} (${row.list.currencyCode}, minimum quantity ${row.minQuantity})`,
                            )
                            .join(', '),
                    },
                );
            }
            await queryClient.invalidateQueries({ queryKey: variantPriceListEntriesQueryKey(id) });
            return !errors.size;
        } finally {
            setSaving(false);
        }
    }

    return {
        id,
        context,
        priceFields,
        taxCategoryId: detail.taxCategoryId,
        form,
        rows,
        revision,
        access,
        isDirty,
        saving,
        valid,
        failed,
        changedScope,
        amount,
        formatValue,
        canEdit,
        hasTier,
        canAdd,
        add,
        cancel,
        save,
        setRows,
        customFields,
    };
}

export type VariantPriceEditor = ReturnType<typeof useVariantPriceEditor>;
