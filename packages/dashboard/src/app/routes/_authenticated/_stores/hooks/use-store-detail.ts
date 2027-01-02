import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { VariablesOf } from '@/vdb/graphql/graphql.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { z } from '@/vdb/lib/zod.js';
import { useLingui } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { withDefaultLanguage } from '../../../../common/language-codes.js';
import { createStoreDocument, storeDetailDocument, updateStoreDocument } from '../stores.graphql.js';

export const STORE_DETAIL_PAGE_ID = 'store-detail';

/**
 * The fields of the Store form: the create form also has the settings of the default Market.
 */
export type StoreFormValues = VariablesOf<typeof createStoreDocument>['input'] &
    Partial<VariablesOf<typeof updateStoreDocument>['input']>;

/**
 * The form, the mutations and the permission checks of the Store detail page. A new Store is
 * created with its default Market and SalesChannel, so the create form also has their settings.
 */
export function useStoreDetail(id: string) {
    const navigate = useNavigate();
    const { t } = useLingui();
    const { isGlobal, refresh } = useScope();
    const { hasPermissions } = usePermissions();
    const creatingNewEntity = id === NEW_ENTITY_PATH;
    const required = { message: t`This field is required` };

    const detail = useDetailPage({
        pageId: STORE_DETAIL_PAGE_ID,
        queryDocument: storeDetailDocument,
        createDocument: createStoreDocument,
        updateDocument: updateStoreDocument,
        setValuesForUpdate: entity => ({
            id: entity.id,
            code: entity.code,
            token: '',
            defaultLanguageCode: entity.defaultLanguageCode,
            poolId: entity.pool.id,
            globalCatalog: entity.globalCatalog,
            trackInventory: entity.trackInventory,
            outOfStockThreshold: entity.outOfStockThreshold,
            customFields: entity.customFields,
        }),
        // A non-nullable enum would otherwise preselect the first currency there is, and the
        // nullable fields would start as false and null rather than the server's defaults.
        setValuesForCreate: () => ({
            currencyCode: null as any,
            trackInventory: true,
            outOfStockThreshold: 0,
            globalCatalog: 'ONLY' as const,
        }),
        transformCreateInput: input => ({
            ...input,
            taxCountryCode: input.taxCountryCode || null,
            // An unset pool is the default CustomerPool
            poolId: input.poolId || undefined,
            availableLanguageCodes: withDefaultLanguage(
                input.availableLanguageCodes,
                input.defaultLanguageCode,
            ),
        }),
        // Store readers may not read sales channels. Keep the existing token on the server
        // unless an administrator enters a replacement.
        transformUpdateInput: input => ({ ...input, token: input.token || undefined }),
        extendSchema: schema =>
            schema.extend({
                code: z.string().regex(/\S/, required),
                // A blank token on update keeps the existing one, but whitespace is rejected like on the server
                token: creatingNewEntity
                    ? z.string().regex(/\S/, required)
                    : z.string().refine(value => value === '' || /\S/.test(value), required),
                // A cleared number input is null, which the server rejects
                outOfStockThreshold: z
                    .number()
                    .int()
                    .nullish()
                    .refine(value => value !== null, required),
                ...(creatingNewEntity
                    ? {
                          currencyCode: z
                              .string()
                              .nullish()
                              .refine(value => !!value, required),
                          defaultTaxZoneId: z.string().min(1, required),
                          defaultShippingZoneId: z.string().min(1, required),
                      }
                    : {}),
            }),
        params: { id },
        onSuccess: async data => {
            toast.success(creatingNewEntity ? t`Successfully created Store` : t`Successfully updated Store`);
            // Other pages list the Stores to pick from
            refresh();
            if (!creatingNewEntity) {
                detail.form.resetField('token');
            }
            detail.resetForm();
            if (creatingNewEntity) {
                await navigate({ to: '/stores/$id', params: { id: data.id } });
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create Store` : t`Failed to update Store`, {
                description: err instanceof Error ? err.message : undefined,
            });
        },
    });

    return {
        ...detail,
        form: detail.form as unknown as UseFormReturn<StoreFormValues>,
        creatingNewEntity,
        // The CustomerPools and a Store's pool are read and changed in a global context only
        canChangePool: isGlobal && hasPermissions(['ReadCustomerPool']),
    };
}
