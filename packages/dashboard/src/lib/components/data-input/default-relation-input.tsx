import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { StatusBadge, orderStateDictionary, type Tone } from '@/vdb/components/ui/status-badge.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import {
    DashboardFormComponentMetadata,
    DashboardFormComponentProps,
    RelationCustomFieldConfig,
} from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled, isRelationCustomFieldConfig } from '@/vdb/framework/form-engine/utils.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { getCustomerName } from '@/vdb/utils/customer-name.js';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';

import { MultiRelationInput, SingleRelationInput } from './relation-input.js';
import { createRelationSelectorConfig } from './relation-selector.js';

interface PlaceholderIconProps {
    letter: string;
    className?: string;
    rounded?: boolean;
}

function PlaceholderIcon({ letter, className = '', rounded = false }: Readonly<PlaceholderIconProps>) {
    return (
        <div
            className={`w-full h-full bg-muted flex items-center justify-center border rounded text-muted-foreground ${rounded ? 'text-sm font-medium' : 'text-xs'} ${className}`}
        >
            {letter}
        </div>
    );
}

interface EntityLabelProps {
    title: string;
    subtitle: string;
    imageUrl?: string;
    placeholderLetter: string;
    statusIndicator?: React.ReactNode;
    rounded?: boolean;
    tooltipText?: string;
}

interface EntityStatusBadgeProps {
    condition: boolean;
    text: React.ReactNode;
    tone?: Tone;
    /** Replaces the icon of `tone`. */
    icon?: React.ReactNode;
}

function EntityStatusBadge({ condition, text, tone = 'neutral', icon }: Readonly<EntityStatusBadgeProps>) {
    if (!condition) return null;

    return (
        <StatusBadge tone={tone} icon={icon}>
            {text}
        </StatusBadge>
    );
}

function EntityLabel({
    title,
    subtitle,
    imageUrl,
    placeholderLetter,
    statusIndicator,
    rounded = false,
    tooltipText,
}: Readonly<EntityLabelProps>) {
    return (
        <Tooltip>
            <TooltipTrigger render={<div className="flex items-center gap-3 w-full" />}>
                <div
                    className={`w-8 h-8 ${rounded ? 'rounded-full' : 'rounded overflow-hidden'} bg-muted flex-shrink-0`}
                >
                    {imageUrl ? (
                        <img
                            src={imageUrl + '?preset=thumb'}
                            alt={title}
                            className="w-full h-full object-cover"
                        />
                    ) : (
                        <PlaceholderIcon letter={placeholderLetter} rounded={rounded} />
                    )}
                </div>
                <div className="flex-1 min-w-0">
                    {/* Only the title truncates, so a long one cannot hide the badge. */}
                    <div className="flex items-baseline-last gap-2 font-medium">
                        <span className="min-w-0 truncate">{title}</span>
                        {statusIndicator}
                    </div>
                    <div className="text-sm text-muted-foreground truncate">{subtitle}</div>
                </div>
            </TooltipTrigger>
            <TooltipContent>{tooltipText || `${title} (${subtitle})`}</TooltipContent>
        </Tooltip>
    );
}

function StoreEntityLabel({ item, texts }: Readonly<{ item: any; texts: EntityTexts }>) {
    const storeCodeLabel = useStoreCodeLabel();
    const currencyCode = item.defaultMarket?.currencyCode;
    const taxLabel =
        item.defaultMarket != null
            ? item.defaultMarket.pricesIncludeTax
                ? texts.pricesIncludeTax
                : texts.pricesExcludeTax
            : undefined;
    const subtitle = [item.defaultLanguageCode, currencyCode, taxLabel].filter(Boolean).join(' • ');
    const tooltipDetails = [item.defaultLanguageCode, currencyCode].filter(Boolean).join(', ');
    return (
        <EntityLabel
            title={storeCodeLabel(item.code)}
            subtitle={subtitle}
            placeholderLetter="ST"
            rounded
            tooltipText={tooltipDetails ? `${item.code} (${tooltipDetails})` : item.code}
        />
    );
}

function createBaseEntityConfig(
    placeholder: string,
    labelKey: 'name' | 'code' | 'emailAddress' = 'name',
    searchField: string = 'name',
) {
    return {
        idKey: 'id',
        labelKey,
        placeholder,
        buildSearchFilter: (term: string) => ({
            [searchField]: { contains: term },
        }),
    } as const;
}

/**
 * The texts of the entity configs. Lingui compiles a `t` call only inside the component or
 * hook that calls `useLingui`, so the texts are built here and passed to `createEntityConfigs`.
 */
function useEntityTexts() {
    const { t } = useLingui();
    return useMemo(
        () => ({
            search: {
                Product: t`Search products...`,
                Customer: t`Search customers...`,
                ProductVariant: t`Search product variants...`,
                Collection: t`Search collections...`,
                Facet: t`Search facets...`,
                FacetValue: t`Search facet values...`,
                Asset: t`Search assets...`,
                Order: t`Search orders...`,
                ShippingMethod: t`Search shipping methods...`,
                PaymentMethod: t`Search payment methods...`,
                Store: t`Search Stores...`,
                CustomerGroup: t`Search customer groups...`,
                Promotion: t`Search promotions...`,
                Administrator: t`Search administrators...`,
                Seller: t`Search sellers...`,
            },
            // The label of the selector button, for one entity and for a list of them.
            select: {
                Product: { single: t`Select product`, multiple: t`Select products` },
                Customer: { single: t`Select customer`, multiple: t`Select customers` },
                ProductVariant: { single: t`Select product variant`, multiple: t`Select product variants` },
                Collection: { single: t`Select collection`, multiple: t`Select collections` },
                Facet: { single: t`Select facet`, multiple: t`Select facets` },
                FacetValue: { single: t`Select facet value`, multiple: t`Select facet values` },
                Asset: { single: t`Select asset`, multiple: t`Select assets` },
                Order: { single: t`Select order`, multiple: t`Select orders` },
                ShippingMethod: { single: t`Select shipping method`, multiple: t`Select shipping methods` },
                PaymentMethod: { single: t`Select payment method`, multiple: t`Select payment methods` },
                Store: { single: t`Select Store`, multiple: t`Select Stores` },
                CustomerGroup: { single: t`Select customer group`, multiple: t`Select customer groups` },
                Promotion: { single: t`Select promotion`, multiple: t`Select promotions` },
                Administrator: { single: t`Select administrator`, multiple: t`Select administrators` },
                Seller: { single: t`Select seller`, multiple: t`Select sellers` },
            },
            sku: (sku: string) => t`SKU: ${sku}`,
            stock: (stock: string) => t`Stock: ${stock}`,
            sizeInKb: (sizeInKb: string) => t`${sizeInKb} KB`,
            pricesIncludeTax: t`Inc. Tax`,
            pricesExcludeTax: t`Ex. Tax`,
            startsAt: (date: string) => t`Starts: ${date}`,
            endsAt: (date: string) => t`Ends: ${date}`,
        }),
        [t],
    );
}

type EntityTexts = ReturnType<typeof useEntityTexts>;

// Entity type mappings from the dev-config.ts - using functions to generate configs
const createEntityConfigs = (
    texts: EntityTexts,
    getTranslatedOrderState: (state: string) => string,
    formatCurrency: (value: number, currency: string) => string,
    formatDate: (value: string | Date, options?: Intl.DateTimeFormatOptions) => string,
    formatNumber: (value: number) => string,
) => ({
    Product: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Product),
        listQuery: graphql(`
            query GetProductsForRelationSelector($options: ProductListOptions) {
                products(options: $options) {
                    items {
                        id
                        name
                        slug
                        enabled
                        featuredAsset {
                            id
                            preview
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={item.name}
                subtitle={item.slug}
                imageUrl={item.featuredAsset?.preview}
                placeholderLetter="P"
                statusIndicator={
                    <EntityStatusBadge condition={!item.enabled} text={<Trans>Disabled</Trans>} />
                }
                tooltipText={`${item.name} (${item.slug})`}
            />
        ),
    }),

    Customer: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Customer, 'emailAddress', 'emailAddress'),
        listQuery: graphql(`
            query GetCustomersForRelationSelector($options: CustomerListOptions) {
                customers(options: $options) {
                    items {
                        id
                        firstName
                        lastName
                        emailAddress
                        phoneNumber
                        user {
                            verified
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => {
            const name = getCustomerName(item);
            // A customer without a name has the email address as the title already
            const email = name === item.emailAddress ? undefined : item.emailAddress;

            return (
                <EntityLabel
                    title={name}
                    subtitle={[email, item.phoneNumber].filter(Boolean).join(' • ')}
                    placeholderLetter={
                        item.firstName?.[0]?.toUpperCase() || item.emailAddress?.[0]?.toUpperCase() || 'U'
                    }
                    rounded
                    statusIndicator={
                        <EntityStatusBadge
                            condition={!item.user?.verified}
                            text={<Trans>Unverified</Trans>}
                            tone="warning"
                        />
                    }
                    tooltipText={email ? `${name} (${email})` : name}
                />
            );
        },
    }),

    ProductVariant: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.ProductVariant),
        buildSearchFilter: (term: string) => ({
            _or: [{ name: { contains: term } }, { sku: { contains: term } }],
        }),
        listQuery: graphql(`
            query GetProductVariantsForRelationSelector($options: ProductVariantListOptions) {
                productVariants(options: $options) {
                    items {
                        id
                        name
                        sku
                        enabled
                        stockOnHand
                        product {
                            name
                            featuredAsset {
                                id
                                preview
                            }
                        }
                        featuredAsset {
                            id
                            preview
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={`${item.product.name} - ${item.name}`}
                subtitle={`${texts.sku(item.sku)} • ${texts.stock(formatNumber(item.stockOnHand ?? 0))}`}
                imageUrl={item.featuredAsset?.preview || item.product.featuredAsset?.preview}
                placeholderLetter="V"
                statusIndicator={
                    <EntityStatusBadge condition={!item.enabled} text={<Trans>Disabled</Trans>} />
                }
                tooltipText={`${item.product.name} - ${item.name} (${texts.sku(item.sku)})`}
            />
        ),
    }),

    Collection: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Collection),
        listQuery: graphql(`
            query GetCollectionsForRelationSelector($options: CollectionListOptions) {
                collections(options: $options) {
                    items {
                        id
                        name
                        slug
                        isPrivate
                        position
                        productVariantCount
                        featuredAsset {
                            id
                            preview
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={item.name}
                subtitle={`${item.slug} • ${plural(item.productVariantCount || 0, { one: '# product', other: '# products' })}`}
                imageUrl={item.featuredAsset?.preview}
                placeholderLetter="C"
                statusIndicator={
                    <EntityStatusBadge condition={item.isPrivate} text={<Trans>Private</Trans>} />
                }
                tooltipText={`${item.name} (${item.slug})`}
            />
        ),
    }),

    Facet: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Facet),
        listQuery: graphql(`
            query GetFacetsForRelationSelector($options: FacetListOptions) {
                facets(options: $options) {
                    items {
                        id
                        name
                        code
                        isPrivate
                        valueList {
                            totalItems
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={item.name}
                subtitle={`${item.code} • ${plural(item.valueList?.totalItems || 0, { one: '# value', other: '# values' })}`}
                placeholderLetter="F"
                rounded
                statusIndicator={
                    <EntityStatusBadge condition={item.isPrivate} text={<Trans>Private</Trans>} />
                }
                tooltipText={`${item.name} (${item.code})`}
            />
        ),
    }),

    FacetValue: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.FacetValue),
        listQuery: graphql(`
            query GetFacetValuesForRelationSelector($options: FacetValueListOptions) {
                facetValues(options: $options) {
                    items {
                        id
                        name
                        code
                        facet {
                            name
                            code
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={item.name}
                subtitle={`${item.facet.name} • ${item.code}`}
                placeholderLetter="FV"
                rounded
                tooltipText={`${item.facet.name}: ${item.name} (${item.code})`}
            />
        ),
    }),

    Asset: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Asset),
        listQuery: graphql(`
            query GetAssetsForRelationSelector($options: AssetListOptions) {
                assets(options: $options) {
                    items {
                        id
                        name
                        preview
                        source
                        mimeType
                        fileSize
                        width
                        height
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => {
            const dimensions = item.width && item.height ? `${item.width}×${item.height}` : '';
            const fileSize = item.fileSize
                ? texts.sizeInKb(formatNumber(Math.round(item.fileSize / 1024)))
                : '';
            const subtitle = [item.mimeType, dimensions, fileSize].filter(Boolean).join(' • ');
            const tooltipDetails = [item.mimeType, dimensions, fileSize].filter(Boolean).join(', ');

            return (
                <EntityLabel
                    title={item.name}
                    subtitle={subtitle}
                    imageUrl={item.preview}
                    placeholderLetter="A"
                    tooltipText={`${item.name} (${tooltipDetails})`}
                />
            );
        },
    }),

    Order: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Order, 'code', 'code'),
        listQuery: graphql(`
            query GetOrdersForRelationSelector($options: OrderListOptions) {
                orders(options: $options) {
                    items {
                        id
                        code
                        state
                        totalWithTax
                        currencyCode
                        orderPlacedAt
                        customer {
                            firstName
                            lastName
                            emailAddress
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => {
            // An order can have no customer, so the name and its separators are optional.
            const customerName = getCustomerName(item.customer);
            const total = formatCurrency(item.totalWithTax, item.currencyCode);

            return (
                <EntityLabel
                    title={item.code}
                    subtitle={[customerName, total].filter(Boolean).join(' • ')}
                    placeholderLetter="O"
                    rounded
                    statusIndicator={
                        <EntityStatusBadge
                            condition={true}
                            text={getTranslatedOrderState(item.state)}
                            tone={orderStateDictionary.toneFor(item.state)}
                            icon={orderStateDictionary.iconFor(item.state)}
                        />
                    }
                    tooltipText={`${[item.code, customerName].filter(Boolean).join(' - ')} (${total})`}
                />
            );
        },
    }),

    // OrderLine: Not available as a list query in the admin API, fallback to basic input

    ShippingMethod: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.ShippingMethod),
        listQuery: graphql(`
            query GetShippingMethodsForRelationSelector($options: ShippingMethodListOptions) {
                shippingMethods(options: $options) {
                    items {
                        id
                        name
                        code
                        description
                        fulfillmentHandlerCode
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={item.name}
                subtitle={`${item.code} • ${item.fulfillmentHandlerCode}`}
                placeholderLetter="S"
                rounded
                tooltipText={`${item.name} (${item.code})`}
            />
        ),
    }),

    PaymentMethod: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.PaymentMethod),
        listQuery: graphql(`
            query GetPaymentMethodsForRelationSelector($options: PaymentMethodListOptions) {
                paymentMethods(options: $options) {
                    items {
                        id
                        name
                        code
                        description
                        enabled
                        handler {
                            code
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={item.name}
                subtitle={`${item.code} • ${item.handler?.code}`}
                placeholderLetter="P"
                rounded
                statusIndicator={
                    <EntityStatusBadge condition={!item.enabled} text={<Trans>Disabled</Trans>} />
                }
                tooltipText={`${item.name} (${item.code})`}
            />
        ),
    }),

    Store: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Store, 'code', 'code'),
        listQuery: graphql(`
            query GetStoresForRelationSelector($options: StoreListOptions) {
                stores(options: $options) {
                    items {
                        id
                        code
                        defaultLanguageCode
                        defaultMarket {
                            currencyCode
                            pricesIncludeTax
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => <StoreEntityLabel item={item} texts={texts} />,
    }),

    CustomerGroup: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.CustomerGroup),
        listQuery: graphql(`
            query GetCustomerGroupsForRelationSelector($options: CustomerGroupListOptions) {
                customerGroups(options: $options) {
                    items {
                        id
                        name
                        customers {
                            totalItems
                        }
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => {
            const customers = plural(item.customers?.totalItems || 0, {
                one: '# customer',
                other: '# customers',
            });
            return (
                <EntityLabel
                    title={item.name}
                    subtitle={customers}
                    placeholderLetter="CG"
                    rounded
                    tooltipText={`${item.name} (${customers})`}
                />
            );
        },
    }),

    Promotion: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Promotion),
        listQuery: graphql(`
            query GetPromotionsForRelationSelector($options: PromotionListOptions) {
                promotions(options: $options) {
                    items {
                        id
                        name
                        couponCode
                        enabled
                        startsAt
                        endsAt
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => {
            const parts = [
                item.couponCode,
                item.startsAt && texts.startsAt(formatDate(item.startsAt, { dateStyle: 'medium' })),
                item.endsAt && texts.endsAt(formatDate(item.endsAt, { dateStyle: 'medium' })),
            ].filter(Boolean);

            return (
                <EntityLabel
                    title={item.name}
                    subtitle={parts.join(' • ')}
                    placeholderLetter="PR"
                    rounded
                    statusIndicator={
                        <EntityStatusBadge condition={!item.enabled} text={<Trans>Disabled</Trans>} />
                    }
                    tooltipText={item.couponCode ? `${item.name} (${item.couponCode})` : item.name}
                />
            );
        },
    }),

    Administrator: createRelationSelectorConfig({
        idKey: 'id',
        labelKey: 'lastName',
        placeholder: texts.search.Administrator,
        // Match the search term against any of the name/email fields independently
        buildSearchFilter: (term: string) => ({
            _or: [
                { firstName: { contains: term } },
                { lastName: { contains: term } },
                { emailAddress: { contains: term } },
            ],
        }),
        listQuery: graphql(`
            query GetAdministratorsForRelationSelector($options: AdministratorListOptions) {
                administrators(options: $options) {
                    items {
                        id
                        firstName
                        lastName
                        emailAddress
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={`${item.firstName} ${item.lastName}`}
                subtitle={item.emailAddress}
                placeholderLetter={item.firstName?.[0]?.toUpperCase() || 'A'}
                rounded
                tooltipText={`${item.firstName} ${item.lastName} (${item.emailAddress})`}
            />
        ),
    }),

    Seller: createRelationSelectorConfig({
        ...createBaseEntityConfig(texts.search.Seller),
        listQuery: graphql(`
            query GetSellersForRelationSelector($options: SellerListOptions) {
                sellers(options: $options) {
                    items {
                        id
                        name
                    }
                    totalItems
                }
            }
        `),
        label: (item: any) => (
            <EntityLabel
                title={item.name}
                subtitle={''}
                placeholderLetter={item.name?.[0]?.toUpperCase() || 'S'}
                rounded
                tooltipText={item.name}
            />
        ),
    }),
});

type DefaultRelationInputProps = DashboardFormComponentProps & {
    entityType?: keyof ReturnType<typeof createEntityConfigs>;
};

export function DefaultRelationInput({
    fieldDef,
    value,
    onChange,
    onBlur,
    name,
    ref,
    disabled,
    entityType,
}: Readonly<DefaultRelationInputProps>) {
    const { t } = useLingui();
    const { getTranslatedOrderState } = useDynamicTranslations();
    const { formatCurrency, formatDate, formatNumber } = useLocalFormat();
    const texts = useEntityTexts();
    const ENTITY_CONFIGS = useMemo(
        () => createEntityConfigs(texts, getTranslatedOrderState, formatCurrency, formatDate, formatNumber),
        [texts, getTranslatedOrderState, formatCurrency, formatDate, formatNumber],
    );
    if (!fieldDef || (!isRelationCustomFieldConfig(fieldDef) && !entityType)) {
        return null;
    }
    const entityName = entityType ?? (fieldDef as RelationCustomFieldConfig).entity;
    // A readonly custom field shows its value but cannot be changed.
    const isDisabled = isFieldDisabled(disabled, fieldDef);
    const config = ENTITY_CONFIGS[entityName as keyof typeof ENTITY_CONFIGS];

    if (!config) {
        // Fallback to plain input if entity type not found
        console.warn(`No relation selector config found for entity: ${entityName}`);
        return (
            <input
                value={value ?? ''}
                // `removeEmptyIdFields` drops an empty string before the mutation, so the relation
                // stays. Only null removes it.
                onChange={e => onChange(e.target.value || null)}
                onBlur={onBlur}
                name={name}
                disabled={isDisabled}
                placeholder={t`Enter ${entityName} ID`}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            />
        );
    }

    const isList = fieldDef.list ?? false;

    if (isList) {
        return (
            <MultiRelationInput
                onBlur={onBlur}
                name={name}
                ref={ref}
                value={value ?? []}
                onChange={onChange}
                config={config}
                disabled={isDisabled}
                selectorLabel={texts.select[entityName as keyof typeof texts.select]?.multiple}
            />
        );
    } else {
        return (
            <SingleRelationInput
                onBlur={onBlur}
                name={name}
                ref={ref}
                value={value}
                onChange={onChange}
                config={config}
                disabled={isDisabled}
                selectorLabel={texts.select[entityName as keyof typeof texts.select]?.single}
            />
        );
    }
}

DefaultRelationInput.metadata = {
    isListInput: 'dynamic',
} as DashboardFormComponentMetadata;
