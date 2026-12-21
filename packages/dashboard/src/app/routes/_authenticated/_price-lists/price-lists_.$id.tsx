import { DateTimeInput } from '@/vdb/components/data-input/datetime-input.js';
import { NumberInput } from '@/vdb/components/data-input/number-input.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { MultiSelect } from '@/vdb/components/shared/multi-select.js';
import { OwnerLabel } from '@/vdb/components/shared/owner-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Field, FieldLabel } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { Switch } from '@/vdb/components/ui/switch.js';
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
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';

import { NewEntityOwnerPicker } from '../../../common/owner/new-entity-owner-picker.js';
import { NewEntityOwnerScope } from '../../../common/owner/new-entity-owner-scope.js';
import { NewEntityOwner } from '../../../common/owner/use-new-entity-owner.js';
import { getLocationStoreScope, storeSearchRouteOptions } from '../../../common/store-search.js';

import { DuplicatePriceListInCurrency } from './components/duplicate-price-list-in-currency.js';
import { PriceListEntriesTable } from './components/price-list-entries-table.js';
import { PriceListTargetsInput } from './components/price-list-targets-input.js';
import { useDuplicatePriceList } from './hooks/use-duplicate-price-list.js';
import { PRICE_LIST_DETAIL_PAGE_ID, usePriceListDetail } from './hooks/use-price-list-detail.js';
import { priceListDetailDocument } from './price-lists.graphql.js';

// A literal, so the skeleton check can read it; the type keeps it equal to the hook's
const pageId: typeof PRICE_LIST_DETAIL_PAGE_ID = 'price-list-detail';

/** A price list is shared, or owned by a Store or a Seller. */
const OWNER_KINDS = ['GLOBAL', 'STORE', 'SELLER'] as const;

export const Route = createFileRoute('/_authenticated/_price-lists/price-lists_/$id')({
    component: PriceListDetailPage,
    ...storeSearchRouteOptions,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'side', blockId: 'enabled', rows: 1 },
                { column: 'side', blockId: 'owner', content: 'list', rows: 1, title: true },
                { column: 'main', blockId: 'main-form', rows: 3 },
                { column: 'main', blockId: 'targets', content: 'list', rows: 2, title: true },
                {
                    column: 'main',
                    blockId: 'custom-fields',
                    content: 'custom-fields',
                    entityType: 'PriceList',
                },
                { column: 'main', blockId: 'entries', content: 'table', rows: 5 },
            ],
        },
    },
    loader: detailPageRouteLoader({
        pageId,
        localScope: getLocationStoreScope,
        queryDocument: priceListDetailDocument,
        breadcrumb: (isNew, entity) => [
            { path: '/price-lists', label: <Trans>Price lists</Trans> },
            isNew ? <Trans>New price list</Trans> : entity?.name,
        ],
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/**
 * The price list page. Placeholder UI: the data, the field rules and the permission checks come
 * from the hooks (`usePriceListDetail`, `useDuplicatePriceList`, `usePriceListEntries`), so a
 * redesign replaces this file and the components in `./components`, never a hook or a document.
 */
function PriceListDetailPage() {
    return (
        <NewEntityOwnerScope kinds={OWNER_KINDS}>
            {newOwner => <PriceListDetail newOwner={newOwner} />}
        </NewEntityOwnerScope>
    );
}

function PriceListDetail({ newOwner }: Readonly<{ newOwner: NewEntityOwner }>) {
    const params = Route.useParams();
    const { t } = useLingui();
    const detail = usePriceListDetail(params.id, newOwner);
    const { form, submitHandler, entity, isPending, isNew, owner, markets, currencies } = detail;
    const { rules, canEdit } = detail;
    const duplicate = useDuplicatePriceList(entity ?? undefined);

    return (
        <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
            <PageTitle>{isNew ? <Trans>New price list</Trans> : (entity?.name ?? '')}</PageTitle>
            <PageActionBar>
                <ActionBarItem
                    itemId="save-button"
                    requiresPermission={
                        isNew ? ['CreatePriceList', 'CreateCatalog'] : ['UpdatePriceList', 'UpdateCatalog']
                    }
                >
                    <Button
                        type="submit"
                        disabled={
                            !newOwner.isComplete ||
                            !canEdit ||
                            !form.formState.isDirty ||
                            !form.formState.isValid ||
                            isPending
                        }
                    >
                        {isNew ? <Trans>Create</Trans> : <Trans>Update</Trans>}
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="side" blockId="enabled">
                    <FormFieldWrapper
                        control={form.control}
                        name="enabled"
                        label={<Trans>Enabled</Trans>}
                        render={({ field }) => (
                            <Switch
                                checked={!!field.value}
                                onCheckedChange={field.onChange}
                                disabled={!rules.enabled}
                            />
                        )}
                    />
                </PageBlock>
                <PageBlock column="side" blockId="owner" title={<Trans>Owner</Trans>}>
                    {newOwner.canPickOwner && <NewEntityOwnerPicker newOwner={newOwner} />}
                    {owner && !newOwner.canPickOwner && (
                        <p className="text-sm text-muted-foreground mt-2" data-testid="price-list-owner">
                            <OwnerLabel owner={owner} globalLabel={t`Shared`} />
                        </p>
                    )}
                    {entity?.isBase && (
                        <p className="text-sm text-muted-foreground mt-2" data-testid="price-list-base-note">
                            <Trans>
                                The base list of its owner in its currency. It holds the variants' base prices
                                and can't be deleted.
                            </Trans>
                        </p>
                    )}
                </PageBlock>
                {entity && rules.duplicate && canEdit && (
                    <PageBlock column="side" blockId="duplicate" title={<Trans>Other currencies</Trans>}>
                        <DuplicatePriceListInCurrency
                            currencies={duplicate.currencies}
                            isPending={duplicate.isPending}
                            onDuplicate={duplicate.duplicate}
                        />
                    </PageBlock>
                )}
                <PageBlock column="main" blockId="main-form">
                    <DetailFormGrid>
                        <FormFieldWrapper
                            control={form.control}
                            name="name"
                            label={<Trans>Name</Trans>}
                            render={({ field }) => <Input {...field} />}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="code"
                            label={<Trans>Code</Trans>}
                            render={({ field }) => <Input {...field} disabled={!rules.code} />}
                        />
                        {isNew ? (
                            <FormFieldWrapper
                                control={form.control}
                                name={'currencyCode' as any}
                                label={<Trans>Currency</Trans>}
                                render={({ field }) => (
                                    <NativeSelect
                                        aria-label={t`Currency`}
                                        value={field.value}
                                        onChange={event => {
                                            field.onChange(event.target.value);
                                            form.setValue('marketIds', []);
                                        }}
                                    >
                                        {Array.from(new Set([field.value, ...currencies]))
                                            .filter(Boolean)
                                            .map(code => (
                                                <NativeSelectOption key={code} value={code}>
                                                    {code}
                                                </NativeSelectOption>
                                            ))}
                                    </NativeSelect>
                                )}
                            />
                        ) : (
                            <Field>
                                <FieldLabel>
                                    <Trans>Currency</Trans>
                                </FieldLabel>
                                <div className="text-sm pt-1.5" data-testid="price-list-currency">
                                    {entity?.currencyCode}
                                </div>
                            </Field>
                        )}
                        {rules.markets && (
                            <FormFieldWrapper
                                control={form.control}
                                name="marketIds"
                                label={<Trans>Markets</Trans>}
                                description={<Trans>None means every Market of the currency.</Trans>}
                                render={({ field }) => (
                                    <MultiSelect
                                        multiple
                                        value={field.value ?? []}
                                        onChange={field.onChange}
                                        items={markets.map(m => ({ value: m.id, label: m.code }))}
                                        placeholder={t`Every Market`}
                                    />
                                )}
                            />
                        )}
                        <FormFieldWrapper
                            control={form.control}
                            name="priority"
                            label={<Trans>Priority</Trans>}
                            description={<Trans>Higher priorities win when several lists apply.</Trans>}
                            render={({ field }) => (
                                <NumberInput
                                    {...field}
                                    value={field.value ?? ''}
                                    disabled={!rules.priority}
                                />
                            )}
                        />
                        <FormFieldWrapper
                            control={form.control}
                            name="pricesIncludeTax"
                            label={<Trans>Prices include tax</Trans>}
                            render={({ field }) => (
                                <NativeSelect
                                    aria-label={t`Prices include tax`}
                                    disabled={!rules.pricesIncludeTax}
                                    value={field.value == null ? '' : String(field.value)}
                                    onChange={event =>
                                        field.onChange(
                                            event.target.value === '' ? null : event.target.value === 'true',
                                        )
                                    }
                                >
                                    {!rules.requiresPricesIncludeTax && (
                                        <NativeSelectOption value="">{t`As the Market sets`}</NativeSelectOption>
                                    )}
                                    <NativeSelectOption value="true">{t`Yes`}</NativeSelectOption>
                                    <NativeSelectOption value="false">{t`No`}</NativeSelectOption>
                                </NativeSelect>
                            )}
                        />
                        {rules.validity && (
                            <>
                                <FormFieldWrapper
                                    control={form.control}
                                    name="validFrom"
                                    label={<Trans>Valid from</Trans>}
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
                                    name="validUntil"
                                    label={<Trans>Valid until</Trans>}
                                    render={({ field }) => (
                                        <DateTimeInput
                                            {...field}
                                            value={field.value}
                                            onChange={value => field.onChange(value)}
                                        />
                                    )}
                                />
                            </>
                        )}
                        {rules.percentageAdjustment && (
                            <FormFieldWrapper
                                control={form.control}
                                name="percentageAdjustment"
                                label={<Trans>Percentage adjustment</Trans>}
                                description={
                                    <Trans>
                                        Taken off the base price of every variant without a price in this
                                        list.
                                    </Trans>
                                }
                                render={({ field }) => (
                                    <NumberInput {...field} value={field.value ?? ''} step={0.01} />
                                )}
                            />
                        )}
                    </DetailFormGrid>
                </PageBlock>
                <PageBlock column="main" blockId="targets" title={<Trans>For</Trans>}>
                    <FormFieldWrapper
                        control={form.control}
                        name="targets"
                        render={({ field }) =>
                            rules.targets ? (
                                <PriceListTargetsInput value={field.value} onChange={field.onChange} />
                            ) : (
                                <p className="text-sm" data-testid="price-list-public-only">
                                    <Trans>Everyone. A base or shared list is for every buyer.</Trans>
                                </p>
                            )
                        }
                    />
                </PageBlock>
                <CustomFieldsPageBlock
                    column="main"
                    entityType="PriceList"
                    control={form.control}
                    disabled={!canEdit}
                />
                {entity && (
                    <PageBlock column="main" blockId="entries" layout="bare">
                        <PriceListEntriesTable
                            priceListId={entity.id}
                            currencyCode={entity.currencyCode}
                            canEdit={canEdit}
                            allowPercentage={rules.percentageEntries}
                        />
                    </PageBlock>
                )}
            </PageLayout>
        </Page>
    );
}
