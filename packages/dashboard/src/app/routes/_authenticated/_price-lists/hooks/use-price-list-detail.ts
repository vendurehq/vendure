import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useLingui } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';

import { ownerFromActiveScope } from '../../../../common/owner/role-owner.js';
import { NewEntityOwner } from '../../../../common/owner/use-new-entity-owner.js';
import {
    canEditPriceList,
    newListFormPatch,
    priceListFieldRules,
    toTargetInputs,
} from '../../../../common/prices/price-list-input.js';
import {
    createPriceListDocument,
    priceListDetailDocument,
    updatePriceListDocument,
} from '../price-lists.graphql.js';

import { usePriceListMarkets } from './use-price-list-markets.js';

export const PRICE_LIST_DETAIL_PAGE_ID = 'price-list-detail';

/**
 * The state of the price list page: the form, the list's owner, the Markets the list can
 * name, which fields the server lets the list set (`rules`), and whether the scope may edit it. A
 * new list is public, enabled, at priority 0 and in the active Market's currency; when its owner
 * changes, its Markets are cleared and its other fields made valid for that owner.
 *
 * Call it inside the page's `NewEntityOwnerScope`, which gives `newOwner`.
 */
export function usePriceListDetail(id: string, newOwner: NewEntityOwner) {
    const { t } = useLingui();
    const navigate = useNavigate();
    const { market, scope, isGlobal, canUseGlobal } = useScope();
    const { hasPermissions } = usePermissions();
    const isNew = id === NEW_ENTITY_PATH;

    const detail = useDetailPage({
        pageId: PRICE_LIST_DETAIL_PAGE_ID,
        queryDocument: priceListDetailDocument,
        createDocument: createPriceListDocument,
        updateDocument: updatePriceListDocument,
        setValuesForCreate: () => ({
            name: '',
            code: '',
            // Replaced by one of the owner's currencies once its Markets are loaded
            currencyCode: (market?.currencyCode ?? '') as any,
            marketIds: [],
            pricesIncludeTax: null,
            priority: 0,
            validFrom: null,
            validUntil: null,
            enabled: true,
            percentageAdjustment: null,
            targets: [{ type: 'public', targetId: null }],
            customFields: {},
        }),
        setValuesForUpdate: entity => ({
            id: entity.id,
            name: entity.name,
            code: entity.code,
            marketIds: entity.marketIds,
            pricesIncludeTax: entity.pricesIncludeTax,
            priority: entity.priority,
            validFrom: entity.validFrom,
            validUntil: entity.validUntil,
            enabled: entity.enabled,
            percentageAdjustment: entity.percentageAdjustment,
            targets: entity.targets,
            // useDetailPage adds customFields to the document, which the generated types do not know
            customFields: (entity as { customFields?: unknown }).customFields,
        }),
        transformCreateInput: input => ({
            ...input,
            targets: toTargetInputs(input.targets),
            owner: newOwner.ownerInput,
        }),
        transformUpdateInput: input =>
            input.targets ? { ...input, targets: toTargetInputs(input.targets) } : input,
        params: { id },
        onSuccess: async data => {
            toast.success(isNew ? t`Created the price list` : t`Updated the price list`);
            detail.resetForm();
            if (isNew && data?.id) {
                await navigate({
                    to: '/price-lists/$id',
                    params: { id: data.id },
                    search: newOwner.createdSearch,
                });
            }
        },
        onError: err => {
            toast.error(isNew ? t`Failed to create the price list` : t`Failed to update the price list`, {
                description: err instanceof Error ? err.message : undefined,
            });
        },
    });

    // An administrator who can't pick the owner creates the list in the page's scope
    const owner = isNew ? (newOwner.owner ?? ownerFromActiveScope(scope, isGlobal)) : detail.entity?.owner;
    const { markets, currencies, currenciesLoading } = usePriceListMarkets(owner);
    const { form } = detail;
    const currencyCode: string | undefined = isNew
        ? form.watch('currencyCode' as any)
        : detail.entity?.currencyCode;
    const ownerKind = owner?.kind;
    const isBase = !!detail.entity?.isBase;
    const code = detail.entity?.code;
    const rules = useMemo(() => priceListFieldRules({ ownerKind, isBase, code }), [ownerKind, isBase, code]);

    // A new list's Markets belong to its owner, so another owner clears them
    const ownerKey = `${owner?.kind}:${owner?.storeId ?? ''}:${owner?.sellerId ?? ''}`;
    const previousOwnerKey = useRef(ownerKey);
    useEffect(() => {
        if (isNew && previousOwnerKey.current !== ownerKey) {
            form.setValue('marketIds', []);
        }
        previousOwnerKey.current = ownerKey;
    }, [isNew, ownerKey, form]);

    // ...and a new list gets the values the server requires for its owner
    const [watchedCurrency, pricesIncludeTax, percentageAdjustment, targets] = form.watch([
        'currencyCode' as any,
        'pricesIncludeTax',
        'percentageAdjustment',
        'targets',
    ]);
    useEffect(() => {
        if (!isNew) {
            return;
        }
        const patch = newListFormPatch(
            { currencyCode: watchedCurrency, pricesIncludeTax, percentageAdjustment, targets },
            rules,
            currencies,
        );
        for (const [field, value] of Object.entries(patch)) {
            form.setValue(field as any, value as any, { shouldDirty: true });
        }
    }, [isNew, watchedCurrency, pricesIncludeTax, percentageAdjustment, targets, rules, currencies, form]);

    const hasEditPermission = isNew
        ? hasPermissions(['CreatePriceList', 'CreateCatalog'])
        : hasPermissions(['UpdatePriceList', 'UpdateCatalog']);

    return {
        ...detail,
        isNew,
        owner,
        currencyCode,
        rules,
        /** True if the scope may edit the list and its entries, as the server checks it. */
        canEdit: hasEditPermission && (isNew || canEditPriceList(owner, scope, canUseGlobal)),
        /** The Markets the list can name: the owner's, in the list's currency. */
        markets: markets.filter(m => m.currencyCode === currencyCode),
        /** The currencies a new list can have: those of the owner's Markets. */
        currencies,
        currenciesLoading,
    };
}
