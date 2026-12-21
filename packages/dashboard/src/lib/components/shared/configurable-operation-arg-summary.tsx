import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { LS_KEY_ARG_SUMMARY_WIDTH_PREFIX } from '@/vdb/constants.js';
import { getInputComponent } from '@/vdb/framework/extension-api/input-component-extensions.js';
import {
    ConfigurableFieldDef,
    DashboardFormComponentSummaryProps,
} from '@/vdb/framework/form-engine/form-engine-types.js';
import { extractFieldOptions, resolveInputComponentId } from '@/vdb/framework/form-engine/utils.js';
import { transformValue } from '@/vdb/framework/form-engine/value-transformers.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { Plural, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { ComponentType, useLayoutEffect, useRef, useState } from 'react';

/**
 * @description
 * Returns true if the given raw (json-string encoded) arg value is empty,
 * i.e. the arg has not yet been configured by the user.
 */
export function isEmptyArgValue(fieldDef: ConfigurableFieldDef, rawValue: string | undefined): boolean {
    if (rawValue == null || rawValue === '') {
        return true;
    }
    if (fieldDef.list) {
        const parsed = transformValue(rawValue, fieldDef, 'json-string', 'parse');
        return Array.isArray(parsed) && parsed.length === 0;
    }
    return false;
}

export interface ArgSummaryProps {
    fieldDef: ConfigurableFieldDef;
    /** The raw json-string encoded arg value */
    value: string;
    omitPrefix?: boolean;
    omitSuffix?: boolean;
}

export function shouldUseListCountSummary(
    isListField: boolean,
    value: unknown,
    listInputMode: boolean | 'dynamic' | undefined,
): boolean {
    const componentHandlesList = listInputMode === true || listInputMode === 'dynamic';
    return isListField && Array.isArray(value) && !componentHandlesList;
}

/**
 * @description
 * Renders a compact summary of a configurable operation arg value, used to
 * label the chips of the operation "sentence" UI.
 *
 * Resolution order:
 * 1. `metadata.summary` of the custom input component registered for the arg
 * 2. A built-in summary for known `ui.component` ids (facet values, product
 *    variants, customer groups, currency, select options)
 * 3. A default summary based on the arg type (boolean, datetime, list count,
 *    plain value)
 */
export function ArgSummary({ fieldDef, value, omitPrefix, omitSuffix }: Readonly<ArgSummaryProps>) {
    // Secret args default to the masked password summary, matching their input, so a redacted or
    // decrypted secret is not shown in plain text.
    const componentId = resolveInputComponentId(fieldDef);
    const CustomComponent = getInputComponent(componentId);
    const parsedValue = transformValue(value, fieldDef, 'json-string', 'parse');
    const isListValue = fieldDef.list === true && Array.isArray(parsedValue);
    const listInputMode = CustomComponent?.metadata?.isListInput;
    const useListCountSummary = shouldUseListCountSummary(fieldDef.list, parsedValue, listInputMode);

    const Summary = useListCountSummary
        ? DefaultArgSummary
        : (CustomComponent?.metadata?.summary ??
          (componentId ? BUILT_IN_SUMMARIES[componentId] : undefined) ??
          DefaultArgSummary);

    const isAffixedComponent =
        !isListValue && (componentId === 'number-form-input' || componentId === 'text-form-input');
    const prefix = isAffixedComponent && !omitPrefix ? fieldDef.ui?.prefix : undefined;
    const suffix = isAffixedComponent && !omitSuffix ? fieldDef.ui?.suffix : undefined;

    return (
        <>
            {prefix}
            <Summary value={parsedValue} fieldDef={fieldDef} />
            {suffix}
        </>
    );
}

function DefaultArgSummary({ value, fieldDef }: Readonly<DashboardFormComponentSummaryProps>) {
    const { t } = useLingui();
    const { formatDate } = useLocalFormat();
    if (Array.isArray(value)) {
        return <>{t`${value.length} selected`}</>;
    }
    if (fieldDef.type === 'boolean') {
        const isTrue = value === true || value === 'true';
        return <>{isTrue ? t`Yes` : t`No`}</>;
    }
    if (fieldDef.type === 'datetime' && value) {
        return <>{formatDate(value)}</>;
    }
    return <>{String(value)}</>;
}

function CurrencySummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    const { market, store } = useScope();
    const { formatCurrency, toMajorUnits, formatNumber } = useLocalFormat();
    const currencyCode = market?.currencyCode ?? store?.defaultMarket?.currencyCode;
    return (
        <>
            {currencyCode
                ? formatCurrency(Number(value), currencyCode)
                : formatNumber(toMajorUnits(Number(value)))}
        </>
    );
}

function PasswordSummary() {
    return <>{'\u2022'.repeat(8)}</>;
}

const MAX_TEXT_SUMMARY_LENGTH = 80;

export function compactText(value: unknown): { full: string; compact: string } {
    const raw = String(value ?? '')
        .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(
            /<\/(address|article|aside|blockquote|div|figcaption|figure|footer|header|h[1-6]|li|main|nav|ol|p|pre|section|table|tr|ul)>/gi,
            ' ',
        );
    let plainText: string;
    if (typeof DOMParser === 'undefined') {
        plainText = raw.replace(/<[^>]*>/g, ' ');
    } else {
        plainText = new DOMParser().parseFromString(raw, 'text/html').body.textContent ?? '';
    }
    const full = plainText.replace(/\s+/g, ' ').trim();
    const compact =
        full.length > MAX_TEXT_SUMMARY_LENGTH
            ? `${full.slice(0, MAX_TEXT_SUMMARY_LENGTH - 1).trimEnd()}\u2026`
            : full;
    return { full, compact };
}

function RichTextSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    const { full, compact } = compactText(value);
    if (full === compact) {
        return <span>{compact}</span>;
    }
    return (
        <Tooltip>
            <TooltipTrigger render={<span />}>{compact}</TooltipTrigger>
            <TooltipContent className="max-w-80">{full}</TooltipContent>
        </Tooltip>
    );
}

export type JsonSummary =
    | { type: 'items'; count: number }
    | { type: 'properties'; count: number }
    | { type: 'text'; value: string };

export function getJsonSummary(value: unknown): JsonSummary {
    let parsed = value;
    if (typeof value === 'string') {
        try {
            parsed = JSON.parse(value);
        } catch {
            return { type: 'text', value: compactText(value).compact };
        }
    }
    if (Array.isArray(parsed)) {
        return { type: 'items', count: parsed.length };
    }
    if (parsed !== null && typeof parsed === 'object') {
        return { type: 'properties', count: Object.keys(parsed).length };
    }
    return { type: 'text', value: String(parsed) };
}

function JsonSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    const summary = getJsonSummary(value);
    if (summary.type === 'items') {
        return <Plural value={summary.count} one="# item" other="# items" />;
    }
    if (summary.type === 'properties') {
        return <Plural value={summary.count} one="# property" other="# properties" />;
    }
    return <>{summary.value}</>;
}

function SelectOptionsSummary({ value, fieldDef }: Readonly<DashboardFormComponentSummaryProps>) {
    const {
        settings: { displayLanguage },
    } = useUserSettings();
    const options = extractFieldOptions(fieldDef);
    const labelFor = (val: any) => {
        const option = options.find(o => o.value === val);
        if (!option?.label) {
            return String(val);
        }
        const translation = option.label.find(l => l.languageCode === displayLanguage);
        return translation?.value ?? option.label[0]?.value ?? String(val);
    };
    const values = Array.isArray(value) ? value : [value];
    return <NameList names={values.map(labelFor)} />;
}

const facetValueSummaryDocument = graphql(`
    query FacetValueSummary($options: FacetValueListOptions) {
        facetValues(options: $options) {
            items {
                id
                name
                facet {
                    id
                    name
                }
            }
        }
    }
`);

function FacetValueSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    return (
        <EntityNamesSummary
            ids={toIdArray(value)}
            queryKey="FacetValueSummary"
            fetch={ids => api.query(facetValueSummaryDocument, idFilter(ids))}
            names={data => data.facetValues.items.map(item => `${item.name} (${item.facet.name})`)}
        />
    );
}

const productVariantSummaryDocument = graphql(`
    query ProductVariantSummary($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            items {
                id
                name
            }
        }
    }
`);

function ProductVariantSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    return (
        <EntityNamesSummary
            ids={toIdArray(value)}
            queryKey="ProductVariantSummary"
            fetch={ids => api.query(productVariantSummaryDocument, idFilter(ids))}
            names={data => data.productVariants.items.map(item => item.name)}
        />
    );
}

const productSummaryDocument = graphql(`
    query ProductSummary($options: ProductListOptions) {
        products(options: $options) {
            items {
                id
                name
            }
        }
    }
`);

function ProductSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    return (
        <EntityNamesSummary
            ids={toIdArray(value)}
            queryKey="ProductSummary"
            fetch={ids => api.query(productSummaryDocument, idFilter(ids))}
            names={data => data.products.items.map(item => item.name)}
        />
    );
}

function ProductMultiSummary({ value, fieldDef }: Readonly<DashboardFormComponentSummaryProps>) {
    return fieldDef.ui?.selectionMode === 'variant' ? (
        <ProductVariantSummary value={value} fieldDef={fieldDef} />
    ) : (
        <ProductSummary value={value} fieldDef={fieldDef} />
    );
}

const customerGroupSummaryDocument = graphql(`
    query CustomerGroupSummary($options: CustomerGroupListOptions) {
        customerGroups(options: $options) {
            items {
                id
                name
            }
        }
    }
`);

const marketSummaryDocument = graphql(`
    query MarketSummary($options: MarketListOptions) {
        markets(options: $options) {
            items {
                id
                code
            }
        }
    }
`);

function MarketSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    return (
        <EntityNamesSummary
            ids={toIdArray(value)}
            queryKey="MarketSummary"
            fetch={ids => api.query(marketSummaryDocument, idFilter(ids))}
            names={data => data.markets.items.map(item => item.code)}
        />
    );
}

const salesChannelSummaryDocument = graphql(`
    query SalesChannelSummary($options: SalesChannelListOptions) {
        salesChannels(options: $options) {
            items {
                id
                code
            }
        }
    }
`);

function SalesChannelSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    return (
        <EntityNamesSummary
            ids={toIdArray(value)}
            queryKey="SalesChannelSummary"
            fetch={ids => api.query(salesChannelSummaryDocument, idFilter(ids))}
            names={data => data.salesChannels.items.map(item => item.code)}
        />
    );
}

function CustomerGroupSummary({ value }: Readonly<DashboardFormComponentSummaryProps>) {
    return (
        <EntityNamesSummary
            ids={toIdArray(value)}
            queryKey="CustomerGroupSummary"
            fetch={ids => api.query(customerGroupSummaryDocument, idFilter(ids))}
            names={data => data.customerGroups.items.map(item => item.name)}
        />
    );
}

const MAX_DISPLAYED_NAMES = 2;

function NameList({ names }: Readonly<{ names: string[] }>) {
    const displayed = names.slice(0, MAX_DISPLAYED_NAMES);
    const overflow = names.length - displayed.length;
    if (overflow === 0) {
        return <span>{displayed.join(', ')}</span>;
    }
    return (
        <Tooltip>
            <TooltipTrigger render={<span />}>
                {displayed.join(', ')}
                <span className="text-muted-foreground"> +{overflow}</span>
            </TooltipTrigger>
            <TooltipContent className="max-w-80">{names.join(', ')}</TooltipContent>
        </Tooltip>
    );
}

/** The width in px stored under `key`, or undefined. Blocked or malformed storage gives undefined. */
function readSummaryWidth(key: string): number | undefined {
    try {
        const width = Number(localStorage.getItem(LS_KEY_ARG_SUMMARY_WIDTH_PREFIX + key));
        return width > 0 ? width : undefined;
    } catch {
        return undefined;
    }
}

function writeSummaryWidth(key: string, width: number) {
    try {
        localStorage.setItem(LS_KEY_ARG_SUMMARY_WIDTH_PREFIX + key, String(width));
    } catch {
        // Storage can be full or blocked.
    }
}

/**
 * The names of the entities an arg holds. While they load, a skeleton holds their
 * place, so the sentence does not show a count that then changes to the names. The
 * skeleton has the width the names had at the last load, so the parts of the
 * sentence after it keep their place. If the names cannot load, the count shows.
 */
function EntityNamesSummary<TData>({
    ids,
    queryKey,
    fetch,
    names,
}: Readonly<{
    ids: string[];
    queryKey: string;
    fetch: (ids: string[]) => Promise<TData>;
    names: (data: TData) => string[];
}>) {
    const { t } = useLingui();
    const { data, isLoading } = useQuery({
        queryKey: [queryKey, ids],
        queryFn: () => fetch(ids),
        enabled: ids.length > 0,
        placeholderData: undefined,
    });
    const widthKey = `${queryKey}:${ids.join(',')}`;
    const [rememberedWidth] = useState(() => readSummaryWidth(widthKey));
    const namesRef = useRef<HTMLSpanElement>(null);
    useLayoutEffect(() => {
        const width = namesRef.current?.getBoundingClientRect().width;
        if (width) writeSummaryWidth(widthKey, width);
    }, [data, widthKey]);
    if (data) {
        return (
            <span ref={namesRef}>
                <NameList names={names(data)} />
            </span>
        );
    }
    if (isLoading) {
        return (
            <span data-slot="arg-summary-skeleton">
                <Skeleton
                    className="inline-block h-[0.8lh] w-24 align-middle"
                    style={rememberedWidth ? { width: rememberedWidth } : undefined}
                    aria-hidden="true"
                />
                <span className="sr-only">{t`Loading…`}</span>
            </span>
        );
    }
    return <>{t`${ids.length} selected`}</>;
}

function idFilter(ids: string[]) {
    return { options: { filter: { id: { in: ids } } } };
}

function toIdArray(value: any): string[] {
    if (Array.isArray(value)) {
        return value.map(String);
    }
    if (value == null || value === '') {
        return [];
    }
    return [String(value)];
}

const BUILT_IN_SUMMARIES: Record<string, ComponentType<DashboardFormComponentSummaryProps>> = {
    'currency-form-input': CurrencySummary,
    'html-editor-form-input': RichTextSummary,
    'json-editor-form-input': JsonSummary,
    'password-form-input': PasswordSummary,
    'product-multi-form-input': ProductMultiSummary,
    'product-multi-input': ProductMultiSummary,
    'rich-text-form-input': RichTextSummary,
    'select-form-input': SelectOptionsSummary,
    'facet-value-form-input': FacetValueSummary,
    'facet-value-input': FacetValueSummary,
    'product-selector-form-input': ProductVariantSummary,
    'customer-group-form-input': CustomerGroupSummary,
    'market-form-input': MarketSummary,
    'sales-channel-form-input': SalesChannelSummary,
};
