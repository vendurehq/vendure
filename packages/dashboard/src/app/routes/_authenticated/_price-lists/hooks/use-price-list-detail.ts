import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useLingui } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import {
    createPriceListDocument,
    priceListDetailDocument,
    updatePriceListDocument,
} from '../price-lists.graphql.js';
import { toTargetInputs } from '../utils/price-list-input.js';
import { usePriceListMarkets } from './use-price-list-markets.js';
import { usePriceListOwner } from './use-price-list-owner.js';

export const PRICE_LIST_DETAIL_PAGE_ID = 'price-list-detail';

/**
 * The state of the price list page: the form, the owner of a new list, and the Markets the list
 * can name. A new list is public, enabled, at priority 0 and in the active Market's currency.
 */
export function usePriceListDetail(id: string) {
    const { t } = useLingui();
    const navigate = useNavigate();
    const { market } = useScope();
    const isNew = id === NEW_ENTITY_PATH;
    const newOwner = usePriceListOwner();

    const detail = useDetailPage({
        pageId: PRICE_LIST_DETAIL_PAGE_ID,
        queryDocument: priceListDetailDocument,
        createDocument: createPriceListDocument,
        updateDocument: updatePriceListDocument,
        setValuesForCreate: () => ({
            name: '',
            code: '',
            currencyCode: (market?.currencyCode ?? 'USD') as any,
            marketIds: [],
            pricesIncludeTax: null,
            priority: 0,
            validFrom: null,
            validUntil: null,
            enabled: true,
            percentageAdjustment: null,
            targets: [{ type: 'public', targetId: null }],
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
        }),
        transformCreateInput: input => {
            const { isBase: _isBase, ...rest } = input as typeof input & { isBase?: boolean };
            return {
                ...rest,
                targets: toTargetInputs(input.targets),
                owner: newOwner.ownerInput,
            };
        },
        transformUpdateInput: input =>
            input.targets ? { ...input, targets: toTargetInputs(input.targets) } : input,
        params: { id },
        onSuccess: async data => {
            toast.success(isNew ? t`Created the price list` : t`Updated the price list`);
            detail.resetForm();
            if (isNew && data?.id) {
                await navigate({ to: '/price-lists/$id', params: { id: data.id } });
            }
        },
        onError: err => {
            toast.error(isNew ? t`Failed to create the price list` : t`Failed to update the price list`, {
                description: err instanceof Error ? err.message : undefined,
            });
        },
    });

    const owner = isNew ? newOwner.owner : detail.entity?.owner;
    const { markets } = usePriceListMarkets(owner);
    const currencyCode: string | undefined = isNew
        ? detail.form.watch('currencyCode' as any)
        : detail.entity?.currencyCode;

    return {
        ...detail,
        isNew,
        owner,
        newOwner,
        currencyCode,
        /** The Markets the list can name: the owner's, in the list's currency. */
        markets: markets.filter(m => m.currencyCode === currencyCode),
        /** The currencies a new list can have: those of the owner's Markets. */
        currencies: Array.from(new Set(markets.map(m => m.currencyCode))).sort(),
    };
}
