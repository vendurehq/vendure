import { MarketInput, SalesChannelInput } from '@/vdb/components/data-input/market-sales-channel-inputs.js';
import { RichTextInput } from '@/vdb/components/data-input/rich-text-input.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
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

import { NewEntityOwnerScope, newEntityOwnerBlock } from '../../../common/owner/new-entity-owner-scope.js';
import { OwnerStoreScope } from '../../../common/owner/owner-store-scope.js';
import { NewEntityOwner } from '../../../common/owner/use-new-entity-owner.js';
import { getLocationStoreScope, storeSearchRouteOptions } from '../../../common/store-search.js';

import { PaymentEligibilityCheckerSelector } from './components/payment-eligibility-checker-selector.js';
import { PaymentHandlerSelector } from './components/payment-handler-selector.js';
import {
    createPaymentMethodDocument,
    paymentMethodDetailDocument,
    updatePaymentMethodDocument,
} from './payment-methods.graphql.js';

const pageId = 'payment-method-detail';

/** A PaymentMethod is owned by a Store: the one its create mutation is sent in. */
const OWNER_KINDS = ['STORE'] as const;

export const Route = createFileRoute('/_authenticated/_payment-methods/payment-methods_/$id')({
    component: PaymentMethodDetailPage,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'side', blockId: 'enabled', content: 'list', rows: 2 },
                { column: 'side', blockId: 'availability', content: 'list', rows: 2, title: true },
                { column: 'main', blockId: 'main-form', editor: true, translated: true },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'PaymentMethod',
                },
                {
                    column: 'main',
                    blockId: 'payment-eligibility-checker',
                    content: 'list',
                    rows: 1,
                    title: true,
                },
                { column: 'main', blockId: 'payment-handler', content: 'list', rows: 2, title: true },
            ],
        },
    },
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        localScope: getLocationStoreScope,
        queryDocument: paymentMethodDetailDocument,
        breadcrumb(_isNew, entity) {
            return [
                { path: '/payment-methods', label: <Trans>Payment Methods</Trans> },
                _isNew ? <Trans>New payment method</Trans> : entity?.name,
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function PaymentMethodDetailPage() {
    return (
        <NewEntityOwnerScope kinds={OWNER_KINDS}>
            {newOwner => <PaymentMethodDetail newOwner={newOwner} />}
        </NewEntityOwnerScope>
    );
}

function PaymentMethodDetail({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const params = Route.useParams();
    const navigate = useNavigate();
    const creatingNewEntity = params.id === NEW_ENTITY_PATH;
    const { t } = useLingui();

    const { form, submitHandler, entity, isPending, resetForm } = useDetailPage({
        pageId,
        queryDocument: paymentMethodDetailDocument,
        createDocument: createPaymentMethodDocument,
        updateDocument: updatePaymentMethodDocument,
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        setValuesForUpdate: entity => {
            return {
                id: entity.id,
                enabled: entity.enabled,
                name: entity.name,
                code: entity.code,
                description: entity.description,
                checker: entity.checker?.code
                    ? {
                          code: entity.checker?.code,
                          arguments: entity.checker?.args,
                      }
                    : null,
                handler: entity.handler?.code
                    ? {
                          code: entity.handler?.code,
                          arguments: entity.handler?.args,
                      }
                    : null,
                marketIds: entity.markets.map(market => market.id),
                salesChannelIds: entity.salesChannels.map(salesChannel => salesChannel.id),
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
        transformCreateInput: input => {
            return {
                ...input,
                checker: input.checker?.code ? input.checker : undefined,
                handler: input.handler,
            };
        },
        params: { id: params.id },
        onSuccess: async data => {
            toast.success(
                creatingNewEntity
                    ? t`Successfully created payment method`
                    : t`Successfully updated payment method`,
            );
            resetForm();
            if (creatingNewEntity) {
                await navigate({ to: `../$id`, params: { id: data.id }, search: newOwner.createdSearch });
            }
        },
        onError: err => {
            toast.error(
                creatingNewEntity ? t`Failed to create payment method` : t`Failed to update payment method`,
                {
                    description: err instanceof Error ? err.message : 'Unknown error',
                },
            );
        },
    });

    const [checkerArgsValid, setCheckerArgsValid] = useState(true);
    const [handlerArgsValid, setHandlerArgsValid] = useState(true);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>
                {creatingNewEntity ? <Trans>New payment method</Trans> : (entity?.name ?? '')}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdatePaymentMethod']}>
                    <Button
                        type="submit"
                        disabled={
                            !newOwner.isComplete ||
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending ||
                            !checkerArgsValid ||
                            !handlerArgsValid
                        }
                    >
                        {creatingNewEntity ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                {newEntityOwnerBlock(newOwner)}
                <PageBlock column="side" blockId="enabled">
                    <FormFieldWrapper
                        control={form.control}
                        name="enabled"
                        label={<Trans>Enabled</Trans>}
                        render={({ field }) => (
                            <Switch checked={field.value ?? false} onCheckedChange={field.onChange} />
                        )}
                    />
                </PageBlock>
                <PageBlock column="side" blockId="availability" title={<Trans>Availability</Trans>}>
                    <OwnerStoreScope owner={entity?.owner}>
                        <div className="space-y-4">
                            <FormFieldWrapper
                                control={form.control}
                                name="marketIds"
                                label={<Trans>Markets</Trans>}
                                description={
                                    <Trans>Leave empty to offer it in every Market of the Store.</Trans>
                                }
                                render={({ field }) => <MarketInput {...field} />}
                            />
                            <FormFieldWrapper
                                control={form.control}
                                name="salesChannelIds"
                                label={<Trans>Sales channels</Trans>}
                                description={
                                    <Trans>
                                        Leave empty to offer it through every sales channel of the Store.
                                    </Trans>
                                }
                                render={({ field }) => <SalesChannelInput {...field} />}
                            />
                        </div>
                    </OwnerStoreScope>
                </PageBlock>
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <TranslatableFormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                    </DetailFormGrid>
                    <TranslatableFormFieldWrapper
                        control={form.control}
                        name="description"
                        label={<Trans>Description</Trans>}
                        render={({ field }) => <RichTextInput {...field} />}
                    />
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType="PaymentMethod" control={form.control} />
                <PageBlock
                    column="main"
                    blockId="payment-eligibility-checker"
                    title={<Trans>Payment eligibility checker</Trans>}
                >
                    <OwnerStoreScope owner={entity?.owner}>
                        <FormFieldWrapper
                            control={form.control}
                            name="checker"
                            render={({ field }) => (
                                <PaymentEligibilityCheckerSelector
                                    value={field.value}
                                    // `undefined` would fall back to the loaded checker in the form, and the
                                    // update would leave the stored checker as it is. The server clears the
                                    // checker only on `null`.
                                    onChange={value => field.onChange(value ?? null)}
                                    onValidityChange={setCheckerArgsValid}
                                />
                            )}
                        />
                    </OwnerStoreScope>
                </PageBlock>
                <PageBlock column="main" blockId="payment-handler" title={<Trans>Calculator</Trans>}>
                    <OwnerStoreScope owner={entity?.owner}>
                        <FormFieldWrapper
                            control={form.control}
                            name="handler"
                            render={({ field }) => (
                                <PaymentHandlerSelector
                                    value={field.value}
                                    onChange={field.onChange}
                                    onValidityChange={setHandlerArgsValid}
                                />
                            )}
                        />
                    </OwnerStoreScope>
                </PageBlock>
            </PageLayout>
        </Page>
    );
}
