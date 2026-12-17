import { DateTimeInput } from '@/vdb/components/data-input/datetime-input.js';
import { NumberInput } from '@/vdb/components/data-input/number-input.js';
import { RichTextInput } from '@/vdb/components/data-input/rich-text-input.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { LocalScopeProvider } from '@/vdb/components/shared/local-scope-provider.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { NEW_ENTITY_PATH } from '@/vdb/constants.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    CustomFieldsPageBlock,
    DetailFormGrid,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import { dropUnchangedTranslationRows } from '@/vdb/framework/page/strip-unchanged-translations.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { NewEntityOwnerPicker } from '../../../common/owner/new-entity-owner-picker.js';
import { NewEntityOwner, useNewEntityOwner } from '../../../common/owner/use-new-entity-owner.js';
import { getStoreSearchScope, validateStoreSearch } from '../../../common/store-search.js';
import { RoleOwnerKind } from '../_roles/utils/role-owner.js';

import { PromotionActionsSelector } from './components/promotion-actions-selector.js';
import { PromotionConditionsSelector } from './components/promotion-conditions-selector.js';
import {
    createPromotionDocument,
    promotionDetailDocument,
    updatePromotionDocument,
} from './promotions.graphql.js';

const pageId = 'promotion-detail';

/** A Promotion is owned by a Store or a Seller, never shared. */
const OWNER_KINDS: readonly RoleOwnerKind[] = ['STORE', 'SELLER'];

export const Route = createFileRoute('/_authenticated/_promotions/promotions_/$id')({
    component: PromotionDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'side', blockId: 'enabled', content: 'list', rows: 2 },
                { column: 'main', blockId: 'main-form', rows: 3, editor: true },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'Promotion',
                },
                { column: 'main', blockId: 'conditions', content: 'list', rows: 2, title: true },
                { column: 'main', blockId: 'actions', content: 'list', rows: 2, title: true },
            ],
        },
    },
    // A record created in another Store than the Dashboard's opens with that Store
    validateSearch: validateStoreSearch,
    loaderDeps: ({ search }) => ({ store: search.store }),
    loader: detailPageRouteLoader({
        pageId,
        localScope: location => getStoreSearchScope(validateStoreSearch(location.search).store),
        queryDocument: promotionDetailDocument,
        breadcrumb(isNew, entity) {
            return [
                { path: '/promotions', label: <Trans>Promotions</Trans> },
                isNew ? <Trans>New promotion</Trans> : entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function PromotionDetailPage() {
    const params = Route.useParams();
    const { store } = Route.useSearch();
    const newOwner = useNewEntityOwner({
        kinds: OWNER_KINDS,
        isNew: params.id === NEW_ENTITY_PATH,
        store,
    });
    return (
        <LocalScopeProvider scope={newOwner.pageScope}>
            <PromotionDetail newOwner={newOwner} />
        </LocalScopeProvider>
    );
}

function PromotionDetail({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: promotionDetailDocument,
        createDocument: createPromotionDocument,
        transformCreateInput: values => {
            return {
                ...values,
                // The owner picked on the page. Without one, the server gives the active Store
                owner: newOwner.ownerInput,
                startsAt: values.startsAt || undefined,
                endsAt: values.endsAt || undefined,
                conditions: values.conditions.filter(c => c.code !== ''),
                actions: values.actions.filter(a => a.code !== ''),
            };
        },
        updateDocument: updatePromotionDocument,
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                name: entity.name,
                description: entity.description,
                enabled: entity.enabled,
                couponCode: entity.couponCode,
                perCustomerUsageLimit: entity.perCustomerUsageLimit,
                usageLimit: entity.usageLimit,
                startsAt: entity.startsAt,
                endsAt: entity.endsAt,
                conditions: entity.conditions.map(x => ({
                    code: x.code,
                    arguments: x.args.map(a => ({ name: a.name, value: a.value })),
                })),
                actions: entity.actions.map(x => ({
                    code: x.code,
                    arguments: x.args.map(a => ({ name: a.name, value: a.value })),
                })),
                translations: entity.translations.map(translation => ({
                    id: translation.id,
                    languageCode: translation.languageCode,
                    name: translation.name,
                    description: translation.description,
                    customFields: (translation as any).customFields,
                })),
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            if (data.__typename === 'Promotion') {
                toast.success(
                    creatingNewEntity ? t`Successfully created promotion` : t`Successfully updated promotion`,
                );
                resetForm();
                if (creatingNewEntity) {
                    await navigate({ to: `../$id`, params: { id: data.id }, search: newOwner.createdSearch });
                }
            } else {
                toast.error(
                    creatingNewEntity ? t`Failed to create promotion` : t`Failed to update promotion`,
                    {
                        description: data.message,
                    },
                );
            }
        },
        onError: err => {
            toast.error(creatingNewEntity ? t`Failed to create promotion` : t`Failed to update promotion`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    const [conditionsArgsValid, setConditionsArgsValid] = useState(true);
    const [actionsArgsValid, setActionsArgsValid] = useState(true);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{creatingNewEntity ? <Trans>New promotion</Trans> : (entity?.name ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdatePromotion']}>
                    <Button
                        type="submit"
                        disabled={
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending ||
                            !conditionsArgsValid ||
                            !actionsArgsValid ||
                            !newOwner.isComplete
                        }
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {newOwner.canPickOwner && (
                    <PageBlock column="side" blockId="owner" title={<Trans>Owner</Trans>}>
                        <NewEntityOwnerPicker newOwner={newOwner} />
                    </PageBlock>
                )}
                <PageBlock column="side" blockId="enabled">
                    <FormFieldWrapper
                        control={form.control}
                        name="enabled"
                        label={<Trans>Enabled</Trans>}
                        description={<Trans>When enabled, a promotion is available in the shop</Trans>}
                        render={({ field }) => (
                            <Switch checked={field.value} onCheckedChange={field.onChange} />
                        )}
                    />
                </PageBlock>
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <div></div>
                    </DetailFormGrid>
                    <div className="mb-4">
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="description"
                            label={<Trans>Description</Trans>}
                            render={({ field }) => <RichTextInput {...field} />}
                        />
                    </div>
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="startsAt"
                            label={<Trans>Starts at</Trans>}
                            render={({ field }) => (
                                <DateTimeInput
                                    {...field}
                                    value={field.value}
                                    onChange={value => field.onChange(value)}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="endsAt"
                            label={<Trans>Ends at</Trans>}
                            render={({ field }) => (
                                <DateTimeInput
                                    {...field}
                                    value={field.value}
                                    onChange={value => field.onChange(value)}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="couponCode"
                            label={<Trans>Coupon code</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="perCustomerUsageLimit"
                            label={<Trans>Per customer usage limit</Trans>}
                            render={({ field }) => (
                                <NumberInput {...field} value={field.value ?? ''} min={0} />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="usageLimit"
                            label={<Trans>Usage limit</Trans>}
                            render={({ field }) => (
                                <NumberInput {...field} value={field.value ?? ''} min={0} />
                            )}
                        />
                    </DetailFormGrid>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="Promotion" control={form.control} />
                <PageBlock column="main" blockId="conditions" title={<Trans>Conditions</Trans>}>
                    <FormFieldWrapper
                        control={form.control}
                        name="conditions"
                        render={({ field }) => (
                            <PromotionConditionsSelector
                                value={field.value ?? []}
                                onChange={field.onChange}
                                onValidityChange={setConditionsArgsValid}
                            />
                        )}
                    />
                </PageBlock>
                <PageBlock column="main" blockId="actions" title={<Trans>Actions</Trans>}>
                    <FormFieldWrapper
                        control={form.control}
                        name="actions"
                        render={({ field }) => (
                            <PromotionActionsSelector
                                value={field.value ?? []}
                                onChange={field.onChange}
                                onValidityChange={setActionsArgsValid}
                            />
                        )}
                    />
                </PageBlock>
            </PageLayout>
        </Page>
    );
}
