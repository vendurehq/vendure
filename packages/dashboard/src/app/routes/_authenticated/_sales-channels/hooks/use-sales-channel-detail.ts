import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { z } from '@/vdb/lib/zod.js';
import { useLingui } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import { useChannelMarketOptions } from '../../../../common/market-setup/use-store-settings-lists.js';
import { useNewRecordStore } from '../../../../common/store-settings-page/settings-page-store-field.js';
import type { SettingsPageStore } from '../../../../common/store-settings-page/settings-page-store.js';
import {
    addToSalesChannelAssortmentDocument,
    createSalesChannelDocument,
    removeFromSalesChannelAssortmentDocument,
    salesChannelDetailDocument,
    updateSalesChannelDocument,
} from '../sales-channels.graphql.js';

export const SALES_CHANNEL_DETAIL_PAGE_ID = 'sales-channel-detail';

/**
 * The form, the mutations, the Store's Markets and the permission checks of the SalesChannel
 * detail page. A new SalesChannel is created in the Store of the page, or in the active Store.
 */
export function useSalesChannelDetail(
    id: string,
    { storeId: storeIdOfNew, needsStore }: Pick<SettingsPageStore, 'storeId' | 'needsStore'>,
    variantId?: string,
) {
    const navigate = useNavigate();
    const { t } = useLingui();
    const { store } = useScope();
    // The page's scope, which can be global while the Dashboard works in another Store
    const scopedApi = useScopedApi();
    const { hasPermissions } = usePermissions();
    const creatingNewEntity = id === NEW_ENTITY_PATH;
    const required = { message: t`This field is required` };

    const detail = useDetailPage({
        pageId: SALES_CHANNEL_DETAIL_PAGE_ID,
        queryDocument: salesChannelDetailDocument,
        createDocument: createSalesChannelDocument,
        updateDocument: updateSalesChannelDocument,
        setValuesForUpdate: entity => ({
            id: entity.id,
            code: entity.code,
            token: entity.token,
            defaultMarketId: entity.defaultMarket?.id,
            allowedMarketIds: entity.allowedMarkets.map(market => market.id),
            assortment: entity.assortment,
            stockLocationIds: entity.stockLocations.map(location => location.id),
            customFields: entity.customFields,
        }),
        setValuesForCreate: () => ({ assortment: 'ALL_EXCEPT' as const, storeId: storeIdOfNew }),
        transformCreateInput: input => ({
            ...input,
            storeId: storeIdOfNew,
            // The server generates a token when none is given
            token: input.token || undefined,
            defaultMarketId: input.defaultMarketId || undefined,
        }),
        extendSchema: schema =>
            schema.extend({
                code: z.string().regex(/\S/, required),
                ...(creatingNewEntity && needsStore
                    ? {
                          storeId: z
                              .string()
                              .nullish()
                              .refine(value => !!value, required),
                      }
                    : {}),
                // A blank token on create asks the server to generate one, see transformCreateInput
                ...(creatingNewEntity
                    ? { token: z.string().refine(value => value === '' || /\S/.test(value)) }
                    : {}),
            }),
        params: { id },
        onSuccess: async data => {
            toast.success(
                creatingNewEntity
                    ? t`Successfully created Sales Channel`
                    : t`Successfully updated Sales Channel`,
            );
            detail.resetForm();
            if (creatingNewEntity) {
                // The Store keeps the page in the scope it was created in
                await navigate({
                    to: '/sales-channels/$id',
                    params: { id: data.id },
                    search: { variantId, store: storeIdOfNew },
                });
            }
        },
        onError: err => {
            toast.error(
                creatingNewEntity ? t`Failed to create Sales Channel` : t`Failed to update Sales Channel`,
                {
                    description: err instanceof Error ? err.message : undefined,
                },
            );
        },
    });

    useNewRecordStore(detail.form, {
        isNew: creatingNewEntity,
        storeId: storeIdOfNew,
        storeFields: { stockLocationIds: [], allowedMarketIds: [], defaultMarketId: '' },
    });

    const storeId = detail.entity?.storeId ?? storeIdOfNew ?? store?.id ?? '';
    const markets = useChannelMarketOptions(storeId);
    // Keep selections legible even when the Market is beyond the loaded page.
    const options = new Map(markets.items.map(market => [market.id, market.code]));
    for (const market of detail.entity?.allowedMarkets ?? []) {
        options.set(market.id, market.code);
    }
    const defaultMarket = detail.entity?.defaultMarket;
    if (defaultMarket) {
        options.set(defaultMarket.id, defaultMarket.code);
    }
    const salesChannelId = detail.entity?.id;

    return {
        ...detail,
        creatingNewEntity,
        storeId,
        markets,
        marketOptions: Array.from(options, ([value, label]) => ({ value, label })),
        canUpdate: hasPermissions(['UpdateSettings', 'UpdateSalesChannel']),
        assortmentLists: {
            storeId,
            productIds: detail.entity?.assortmentProductIds ?? [],
            variantIds: detail.entity?.assortmentVariantIds ?? [],
            add: (input: { productIds?: string[]; productVariantIds?: string[] }) =>
                scopedApi.mutate(addToSalesChannelAssortmentDocument, {
                    input: { salesChannelId: salesChannelId!, ...input },
                }),
            remove: (input: { productIds?: string[]; productVariantIds?: string[] }) =>
                scopedApi.mutate(removeFromSalesChannelAssortmentDocument, {
                    input: { salesChannelId: salesChannelId!, ...input },
                }),
            onChanged: () => void detail.refreshEntity(),
        },
    };
}
