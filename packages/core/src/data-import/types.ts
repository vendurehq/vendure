import { ConfigurableOperationInput, LanguageCode, Permission } from '@vendure/common/lib/generated-types';

export interface CountryDefinition {
    code: string;
    name: string;
    /** The zone the country is a member of. Left out, the country is in no zone. */
    zone?: string;
}

export interface FacetValueCollectionFilterDefinition {
    code: 'facet-value-filter';
    args: {
        facetValueNames: string[];
        containsAny: boolean;
    };
}

export type CollectionFilterDefinition = FacetValueCollectionFilterDefinition;

export interface CollectionDefinition {
    name: string;
    description?: string;
    slug?: string;
    private?: boolean;
    filters?: CollectionFilterDefinition[];
    inheritFilters?: boolean;
    parentName?: string;
    assetPaths?: string[];
}

export interface RoleDefinition {
    code: string;
    description: string;
    permissions: Permission[];
}

/**
 * @description
 * An object defining initial settings for a new Vendure installation. Use it for test data and for
 * scripted imports, through {@link populate} or the {@link Populator}. For a new project, a base-data
 * {@link Preset} (`vendure seed`) is the simpler start: it creates the same kinds of base data in the
 * same way, from a typical setup for a country or region.
 *
 * @docsCategory import-export
 */
export interface InitialData {
    defaultLanguage: LanguageCode;
    defaultZone: string;
    roles?: RoleDefinition[];
    countries: CountryDefinition[];
    taxRates: Array<{ name: string; percentage: number }>;
    shippingMethods: Array<{ name: string; price: number; taxRate?: number }>;
    paymentMethods: Array<{ name: string; handler: ConfigurableOperationInput }>;
    collections: CollectionDefinition[];
}
