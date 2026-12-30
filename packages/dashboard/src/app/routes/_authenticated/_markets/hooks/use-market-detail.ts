import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { z } from '@/vdb/lib/zod.js';
import { useLingui } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import { withDefaultLanguage } from '../../../../common/language-codes.js';
import { useNewRecordStore } from '../../../../common/store-settings-page/settings-page-store-field.js';
import type { SettingsPageStore } from '../../../../common/store-settings-page/settings-page-store.js';
import {
    addToMarketAssortmentDocument,
    createMarketDocument,
    marketDetailDocument,
    removeFromMarketAssortmentDocument,
    updateMarketDocument,
} from '../markets.graphql.js';

export const MARKET_DETAIL_PAGE_ID = 'market-detail';

/**
 * The form, the mutations and the permission checks of the Market detail page. A new Market is
 * created in the Store of the page, or in the active Store.
 */
export function useMarketDetail(
    id: string,
    { storeId, needsStore }: Pick<SettingsPageStore, 'storeId' | 'needsStore'>,
    variantId?: string,
) {
    const navigate = useNavigate();
    const { t } = useLingui();
    const { refresh } = useScope();
    // The page's scope, which can be global while the Dashboard works in another Store
    const scopedApi = useScopedApi();
    const { hasPermissions } = usePermissions();
    const creatingNewEntity = id === NEW_ENTITY_PATH;
    const required = { message: t`This field is required` };
    const requiredChoice = z
        .string()
        .nullish()
        .refine(value => !!value, required);

    const detail = useDetailPage({
        pageId: MARKET_DETAIL_PAGE_ID,
        queryDocument: marketDetailDocument,
        createDocument: createMarketDocument,
        updateDocument: updateMarketDocument,
        setValuesForUpdate: entity => ({
            id: entity.id,
            code: entity.code,
            currencyCode: entity.currencyCode,
            defaultLanguageCode: entity.defaultLanguageCode,
            availableLanguageCodes: entity.availableLanguageCodes,
            pricesIncludeTax: entity.pricesIncludeTax,
            taxCountryCode: entity.taxCountryCode,
            defaultTaxZoneId: entity.defaultTaxZone?.id,
            defaultShippingZoneId: entity.defaultShippingZone?.id,
            countryIds: entity.countries.map(country => country.id),
            stockLocationIds: entity.stockLocations.map(location => location.id),
            customFields: entity.customFields,
        }),
        // A non-nullable enum would otherwise preselect the first currency there is
        setValuesForCreate: () => ({ currencyCode: null as any, storeId }),
        transformCreateInput: input => ({
            ...input,
            storeId,
            taxCountryCode: input.taxCountryCode || null,
            defaultTaxZoneId: input.defaultTaxZoneId || undefined,
            defaultShippingZoneId: input.defaultShippingZoneId || undefined,
            availableLanguageCodes: withDefaultLanguage(
                input.availableLanguageCodes,
                input.defaultLanguageCode,
            ),
        }),
        transformUpdateInput: (input): typeof input => ({
            ...input,
            // An empty string clears the tax country, which null would leave as it is
            ...(input.taxCountryCode === null ? { taxCountryCode: '' } : {}),
            // Only changed fields are sent, so an unchanged default language is not in the input
            availableLanguageCodes: withDefaultLanguage(
                input.availableLanguageCodes,
                input.defaultLanguageCode ?? detail.form.getValues('defaultLanguageCode'),
            ),
        }),
        extendSchema: schema =>
            schema.extend({
                code: z.string().min(1, required),
                ...(creatingNewEntity
                    ? {
                          ...(needsStore ? { storeId: requiredChoice } : {}),
                          currencyCode: requiredChoice,
                      }
                    : {}),
            }),
        params: { id },
        onSuccess: async data => {
            toast.success(
                creatingNewEntity ? t`Successfully created Market` : t`Successfully updated Market`,
            );
            // The Market picker lists the active Store's Markets
            refresh();
            detail.resetForm();
            if (creatingNewEntity) {
                // The Store keeps the page in the scope it was created in
                await navigate({
                    to: '/markets/$id',
                    params: { id: data.id },
                    search: { variantId, store: storeId },
                });
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create Market` : t`Failed to update Market`, {
                description: err instanceof Error ? err.message : undefined,
            });
        },
    });

    useNewRecordStore(detail.form, {
        isNew: creatingNewEntity,
        storeId,
        storeFields: { stockLocationIds: [] },
    });

    const marketId = detail.entity?.id;
    return {
        ...detail,
        creatingNewEntity,
        canUpdate: hasPermissions(['UpdateSettings', 'UpdateMarket']),
        assortment: {
            storeId: detail.entity?.storeId ?? '',
            productIds: detail.entity?.assortmentProductIds ?? [],
            variantIds: detail.entity?.assortmentVariantIds ?? [],
            add: (input: { productIds?: string[]; productVariantIds?: string[] }) =>
                scopedApi.mutate(addToMarketAssortmentDocument, { input: { marketId: marketId!, ...input } }),
            remove: (input: { productIds?: string[]; productVariantIds?: string[] }) =>
                scopedApi.mutate(removeFromMarketAssortmentDocument, {
                    input: { marketId: marketId!, ...input },
                }),
            onChanged: () => void detail.refreshEntity(),
        },
    };
}
