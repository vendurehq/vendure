import type { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { DashboardCustomProviderDefinition } from '@/vdb/framework/extension-api/custom-providers.js';
import {
    BulkAction,
    DashboardActionBarItem,
    DashboardDataTableViewOptionDefaults,
    DashboardHistoryEntryComponent,
    DashboardLoginExtensions,
    DashboardPageBlockDefinition,
    DashboardRefundDestinationDefinition,
    DashboardToolbarItemDefinition,
    DashboardWidgetDefinition,
    DashboardWidgetFilterDefinition,
} from '@/vdb/framework/extension-api/types/index.js';
import { DashboardFormComponent } from '@/vdb/framework/form-engine/form-engine-types.js';
import { DocumentNode } from 'graphql';

import { DataDisplayComponent } from '../component-registry/component-registry.js';
import { DashboardAlertDefinition } from '../extension-api/types/alerts.js';
import { DataTableDisplayComponent } from '../extension-api/types/data-table.js';
import { NavMenuConfig } from '../nav-menu/nav-menu-extensions.js';
import { PlatformGrantedCapabilitiesStore } from '../platform-promotion/platform-granted-capabilities.js';

export interface GlobalRegistryContents {
    extensionSourceChangeCallbacks: Set<() => void>;
    registerDashboardExtensionCallbacks: Set<() => void>;
    navMenuConfig: NavMenuConfig;
    dashboardActionBarItemRegistry: Map<string, DashboardActionBarItem[]>;
    dashboardPageBlockRegistry: Map<string, DashboardPageBlockDefinition[]>;
    dashboardWidgetRegistry: Map<string, DashboardWidgetDefinition>;
    excludedDashboardWidgets: Set<string>;
    dashboardWidgetFilterRegistry: Map<string, DashboardWidgetFilterDefinition>;
    dashboardAlertRegistry: Map<string, DashboardAlertDefinition>;
    inputComponents: Map<string, DashboardFormComponent>;
    displayComponents: Map<string, DataDisplayComponent | DataTableDisplayComponent>;
    bulkActionsRegistry: Map<string, BulkAction[]>;
    listQueryDocumentRegistry: Map<string, DocumentNode[]>;
    detailQueryDocumentRegistry: Map<string, DocumentNode[]>;
    viewOptionDefaultsRegistry: Map<string, DashboardDataTableViewOptionDefaults>;
    additionalColumnsRegistry: Map<string, Record<string, ColumnDefWithMetaDependencies<any>>>;
    loginExtensions: DashboardLoginExtensions;
    historyEntries: Map<string, DashboardHistoryEntryComponent['component']>;
    refundDestinations: Map<string, DashboardRefundDestinationDefinition>;
    navMenuModifiers: Array<(config: NavMenuConfig) => NavMenuConfig>;
    dashboardToolbarItemRegistry: Map<string, DashboardToolbarItemDefinition>;
    dashboardCustomProvidersRegistry: Map<string, DashboardCustomProviderDefinition>;
    platformGrantedCapabilities: PlatformGrantedCapabilitiesStore;
}
