import { DashboardCustomProviderDefinition } from '@/vdb/framework/extension-api/custom-providers.js';
import {
    BulkAction,
    DashboardActionBarItem,
    DashboardDataTableViewOptionDefaults,
    DashboardHistoryEntryComponent,
    DashboardPageBlockDefinition,
    DashboardPriceListTargetInputDefinition,
    DashboardRefundDestinationDefinition,
    DashboardToolbarItemDefinition,
    DashboardWidgetDefinition,
    DashboardWidgetFilterDefinition,
    RegisteredLoginExtensions,
} from '@/vdb/framework/extension-api/types/index.js';
import { DashboardFormComponent } from '@/vdb/framework/form-engine/form-engine-types.js';
import { DocumentNode } from 'graphql';

import { DataDisplayComponent } from '../component-registry/component-registry.js';
import {
    DashboardCommandPaletteItemDefinition,
    DashboardCommandPaletteSourceDefinition,
} from '../extension-api/types/command-palette.js';
import { DataTableDisplayComponent } from '../extension-api/types/data-table.js';
import { NavMenuConfig } from '../nav-menu/nav-menu-extensions.js';

export interface GlobalRegistryContents {
    extensionSourceChangeCallbacks: Set<() => void>;
    registerDashboardExtensionCallbacks: Set<() => void>;
    navMenuConfig: NavMenuConfig;
    dashboardActionBarItemRegistry: Map<string, DashboardActionBarItem[]>;
    dashboardPageBlockRegistry: Map<string, DashboardPageBlockDefinition[]>;
    dashboardWidgetRegistry: Map<string, DashboardWidgetDefinition>;
    excludedDashboardWidgets: Set<string>;
    dashboardWidgetFilterRegistry: Map<string, DashboardWidgetFilterDefinition>;
    inputComponents: Map<string, DashboardFormComponent>;
    displayComponents: Map<string, DataDisplayComponent | DataTableDisplayComponent>;
    bulkActionsRegistry: Map<string, BulkAction[]>;
    listQueryDocumentRegistry: Map<string, DocumentNode[]>;
    detailQueryDocumentRegistry: Map<string, DocumentNode[]>;
    viewOptionDefaultsRegistry: Map<string, DashboardDataTableViewOptionDefaults>;
    loginExtensions: RegisteredLoginExtensions;
    historyEntries: Map<string, DashboardHistoryEntryComponent['component']>;
    refundDestinations: Map<string, DashboardRefundDestinationDefinition>;
    priceListTargetInputs: Map<string, DashboardPriceListTargetInputDefinition>;
    navMenuModifiers: Array<(config: NavMenuConfig) => NavMenuConfig>;
    dashboardToolbarItemRegistry: Map<string, DashboardToolbarItemDefinition>;
    commandPaletteItemRegistry: Map<string, DashboardCommandPaletteItemDefinition>;
    commandPaletteSourceRegistry: Map<string, DashboardCommandPaletteSourceDefinition>;
    dashboardCustomProvidersRegistry: Map<string, DashboardCustomProviderDefinition>;
}
