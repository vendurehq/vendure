import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { z } from '@/vdb/lib/zod.js';
import { useLingui } from '@lingui/react/macro';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import {
    createCustomerPoolDocument,
    customerPoolDetailDocument,
    updateCustomerPoolDocument,
} from '../customer-pools.graphql.js';

export const CUSTOMER_POOL_DETAIL_PAGE_ID = 'customer-pool-detail';

/**
 * The form and the mutations of the CustomerPool detail page.
 */
export function useCustomerPoolDetail(id: string) {
    const navigate = useNavigate();
    const { t } = useLingui();
    const creatingNewEntity = id === NEW_ENTITY_PATH;

    const detail = useDetailPage({
        pageId: CUSTOMER_POOL_DETAIL_PAGE_ID,
        queryDocument: customerPoolDetailDocument,
        createDocument: createCustomerPoolDocument,
        updateDocument: updateCustomerPoolDocument,
        setValuesForUpdate: entity => ({ id: entity.id, code: entity.code }),
        extendSchema: schema =>
            schema.extend({ code: z.string().min(1, { message: t`This field is required` }) }),
        params: { id },
        onSuccess: async data => {
            toast.success(
                creatingNewEntity
                    ? t`Successfully created customer pool`
                    : t`Successfully updated customer pool`,
            );
            detail.resetForm();
            if (creatingNewEntity) {
                await navigate({ to: '/customer-pools/$id', params: { id: data.id } });
            }
        },
        onError: err => {
            toast.error(
                creatingNewEntity ? t`Failed to create customer pool` : t`Failed to update customer pool`,
                { description: err instanceof Error ? err.message : undefined },
            );
        },
    });

    return { ...detail, creatingNewEntity };
}
