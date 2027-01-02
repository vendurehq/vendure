import { LS_KEY_USER_SETTINGS, SETTINGS_STORE_KEY_USER_SETTINGS } from '@/vdb/constants.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { QueryClient, useMutation, useQuery } from '@tanstack/react-query';
import { ColumnFiltersState } from '@tanstack/react-table';
import React, { createContext, useEffect, useRef, useState } from 'react';
import { api } from '../graphql/api.js';
import {
    getSettingsStoreValueDocument,
    setSettingsStoreValueDocument,
} from '../graphql/settings-store-operations.js';
import { Theme } from './theme-provider.js';

export interface TableSettings {
    columnVisibility?: Record<string, boolean>;
    columnOrder?: string[];
    columnFilters?: ColumnFiltersState;
    pageSize?: number;
}

/**
 * @description
 * A persisted Insights widget instance. Stores the layout and any per-instance
 * config overrides for a single widget instance, keyed by `instanceId`.
 */
export interface PersistedWidgetInstance {
    instanceId: string;
    widgetId: string;
    layout: { x: number; y: number; w: number; h: number };
    config?: Record<string, unknown>;
}

export interface UserSettings {
    displayLanguage: string;
    displayLocale?: string;
    contentLanguage: string;
    theme: Theme;
    displayUiExtensionPoints: boolean;
    mainNavExpanded: boolean;
    activeChannelId: string;
    devMode: boolean;
    hasSeenOnboarding: boolean;
    tableSettings?: Record<string, TableSettings>;
    /**
     * @deprecated Superseded by `widgetInstances`. Still read as a fallback so existing
     * saved layouts migrate transparently on load; no longer written to.
     */
    widgetLayout?: Record<string, { x: number; y: number; w: number; h: number }>;
    /**
     * @description
     * The persisted Insights widget instances, storing each instance's layout and any
     * per-instance config overrides. Replaces `widgetLayout`.
     */
    widgetInstances?: PersistedWidgetInstance[];
    /**
     * @description
     * The ids of Insights widgets the user has hidden. Uses a hidden-list model so that
     * newly registered widgets are visible by default with no migration needed.
     */
    hiddenWidgets?: string[];
}

const defaultSettings: UserSettings = {
    displayLanguage: 'en',
    displayLocale: undefined,
    contentLanguage: 'en',
    theme: 'system',
    displayUiExtensionPoints: false,
    mainNavExpanded: true,
    activeChannelId: '',
    devMode: false,
    hasSeenOnboarding: false,
    tableSettings: {},
};

export interface UserSettingsContextType {
    /**
     * @description
     * Whether the server-side SettingsStore is available to use
     * (i.e. the Vendure instance has the DashboardPlugin configured)
     */
    settingsStoreIsAvailable: boolean;
    /**
     * @description
     * Whether the settings have finished resolving — either the server-side value has
     * loaded, or the SettingsStore was determined to be unavailable and local settings
     * are in effect. Consumers that initialize state from settings (e.g. the Insights
     * page draft) should wait for this before their one-shot initialization, so they
     * seed from the authoritative (server) values rather than the transient local ones.
     */
    settingsReady: boolean;
    /**
     * @description
     * Changes whenever the settings are initialized from the server, including after a late
     * successful read that follows a failed one. `settingsReady` stays true in that case, so
     * consumers which seed their state from the settings re-seed it when this value changes.
     */
    settingsInitializedAt: number;
    settings: UserSettings;
    /**
     * @description
     * Discards the settings of the current session and reverts to the default settings, so
     * that the next successful read initializes them from the new session's stored value.
     * Nothing is saved until then. Called by the `AuthProvider` on logout.
     */
    resetServerSettings: () => void;
    setDisplayLanguage: (language: string) => void;
    setDisplayLocale: (locale: string | undefined) => void;
    setContentLanguage: (language: string) => void;
    setTheme: (theme: Theme) => void;
    setDisplayUiExtensionPoints: (display: boolean) => void;
    setMainNavExpanded: (expanded: boolean) => void;
    setActiveChannelId: (channelId: string) => void;
    setDevMode: (devMode: boolean) => void;
    setHasSeenOnboarding: (hasSeen: boolean) => void;
    setTableSettings: <K extends keyof TableSettings>(
        tableId: string,
        key: K,
        value: TableSettings[K],
    ) => void;
    /**
     * @deprecated Superseded by `saveWidgetInstanceLayouts`. The legacy `widgetLayout` field it
     * writes to is only read as a migration fallback and is no longer written by the Insights page.
     */
    setWidgetLayout: (layoutConfig: Record<string, { x: number; y: number; w: number; h: number }>) => void;
    /**
     * @description
     * Persists the layout for the given widget instances, preserving each instance's
     * existing config. The passed `layouts` are treated as the complete set of instances
     * for every widget in `loadedWidgetIds`, so any previously-persisted instance whose
     * widget was loaded but is no longer present (e.g. a removed multi-instance widget) is
     * dropped. Instances belonging to widgets that were not loaded (e.g. permission-filtered
     * ones) are preserved untouched. Used when committing the Insights layout on "Save Layout".
     */
    saveWidgetInstanceLayouts: (
        layouts: Array<Pick<PersistedWidgetInstance, 'instanceId' | 'widgetId' | 'layout' | 'config'>>,
        loadedWidgetIds: string[],
    ) => void;
    /**
     * @description
     * Persists the config override for a single widget instance immediately, preserving
     * its layout. Creates the instance entry if it does not yet exist.
     */
    updateWidgetInstanceConfig: (params: {
        instanceId: string;
        widgetId: string;
        layout: { x: number; y: number; w: number; h: number };
        config: Record<string, unknown>;
    }) => void;
    setHiddenWidgets: (widgetIds: string[]) => void;
}

/**
 * Applies the changes the user made since a failed read (`base` is the local state at the time of
 * the failure, `current` the local state now) over the stored value. Table settings are merged per
 * table and per key, so a change to one key keeps the table's other stored keys.
 */
function mergeChangesSince(base: UserSettings, current: UserSettings, stored: UserSettings): UserSettings {
    const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
    const merged: Record<string, unknown> = { ...stored };
    const currentRecord = current as unknown as Record<string, unknown>;
    const baseRecord = base as unknown as Record<string, unknown>;
    for (const key of Object.keys(currentRecord)) {
        if (key !== 'tableSettings' && changed(currentRecord[key], baseRecord[key])) {
            merged[key] = currentRecord[key];
        }
    }
    const tableIds = new Set([
        ...Object.keys(base.tableSettings ?? {}),
        ...Object.keys(current.tableSettings ?? {}),
    ]);
    if (tableIds.size > 0) {
        const tableSettings: Record<string, TableSettings> = {
            ...(stored.tableSettings ?? {}),
        };
        for (const tableId of tableIds) {
            const baseTable: Record<string, unknown> = { ...(base.tableSettings?.[tableId] ?? {}) };
            const currentTable: Record<string, unknown> = {
                ...(current.tableSettings?.[tableId] ?? {}),
            };
            const table: Record<string, unknown> = { ...(stored.tableSettings?.[tableId] ?? {}) };
            const keys = new Set([...Object.keys(baseTable), ...Object.keys(currentTable)]);
            for (const key of keys) {
                if (changed(currentTable[key], baseTable[key])) {
                    table[key] = currentTable[key];
                }
            }
            tableSettings[tableId] = table as TableSettings;
        }
        merged.tableSettings = tableSettings;
    }
    return merged as unknown as UserSettings;
}

export const UserSettingsContext = createContext<UserSettingsContextType | undefined>(undefined);

interface UserSettingsProviderProps {
    queryClient?: QueryClient;
    /**
     * @description
     * The display language to use before sign-in when this browser has no saved
     * Dashboard language, resolved from the browser's preferred languages
     * against the configured Dashboard languages. A saved language takes
     * precedence over it, and authenticated server settings take precedence
     * over both once they load. It is not persisted as a saved preference
     * unless the user explicitly selects a language.
     */
    initialDisplayLanguage?: string;
    children: React.ReactNode;
}

export const UserSettingsProvider: React.FC<UserSettingsProviderProps> = ({
    queryClient,
    initialDisplayLanguage,
    children,
}) => {
    // Load settings from localStorage or use defaults. A saved display language
    // wins over the browser-detected initial language; without one, the initial
    // language (or the configured default it falls back to) is used before sign-in.
    const loadSettings = (): { settings: UserSettings; hasSavedDisplayLanguage: boolean } => {
        const detectedSettings: UserSettings = {
            ...defaultSettings,
            displayLanguage: initialDisplayLanguage ?? defaultSettings.displayLanguage,
        };
        try {
            const storedSettings = localStorage.getItem(LS_KEY_USER_SETTINGS);
            if (storedSettings) {
                const parsed = JSON.parse(storedSettings) as Partial<UserSettings>;
                const hasSavedDisplayLanguage =
                    typeof parsed.displayLanguage === 'string' && parsed.displayLanguage.length > 0;
                return {
                    settings: {
                        ...detectedSettings,
                        ...parsed,
                        displayLanguage: hasSavedDisplayLanguage
                            ? (parsed.displayLanguage as string)
                            : detectedSettings.displayLanguage,
                    },
                    hasSavedDisplayLanguage,
                };
            }
        } catch (e) {
            console.error('Failed to load user settings from localStorage', e);
        }
        return { settings: detectedSettings, hasSavedDisplayLanguage: false };
    };

    const [initialSettings] = useState(loadSettings);
    const [settings, setSettings] = useState<UserSettings>(initialSettings.settings);
    // Whether the display language was explicitly saved (in this browser, on the
    // server, or selected in this session) rather than browser-detected. Only a
    // saved language is persisted to localStorage, so detection keeps working
    // on later visits and after logout.
    const displayLanguageIsSavedRef = useRef(initialSettings.hasSavedDisplayLanguage);
    const [settingsStoreIsAvailable, setSettingsStoreIsAvailable] = useState<boolean>(true);
    const [serverSettings, setServerSettings] = useState<UserSettings | null>(null);
    const [isReady, setIsReady] = useState(false);
    const previousContentLanguage = useRef(settings.contentLanguage);
    const saveInProgressRef = useRef(false);
    // The local settings as they were when a read failed (other than FORBIDDEN). Changes made after
    // that point are merged over the stored value once a later read succeeds.
    const failedReadSnapshotRef = useRef<UserSettings | null>(null);
    const [settingsInitializedAt, setSettingsInitializedAt] = useState<number>(0);

    // Load settings from server on mount
    const {
        data: serverSettingsResponse,
        isSuccess: serverSettingsLoaded,
        isError: serverSettingsErrored,
        error,
    } = useQuery({
        queryKey: ['user-settings', SETTINGS_STORE_KEY_USER_SETTINGS],
        queryFn: () => api.query(getSettingsStoreValueDocument, { key: SETTINGS_STORE_KEY_USER_SETTINGS }),
        retry: false,
        staleTime: 0,
        enabled: settingsStoreIsAvailable,
        // The previous session's value must not be read as a successful read of the next one
        placeholderData: undefined,
    });

    useEffect(() => {
        if (
            settingsStoreIsAvailable &&
            error?.message.includes(
                `Settings store field not registered: ${SETTINGS_STORE_KEY_USER_SETTINGS}`,
            )
        ) {
            logSettingsStoreWarning();
            setSettingsStoreIsAvailable(false);
        }
    }, [settingsStoreIsAvailable, error]);

    // Mutation to save settings to server
    const saveToServerMutation = useMutation({
        mutationFn: (settingsToSave: UserSettings) =>
            api.mutate(setSettingsStoreValueDocument, {
                input: { key: SETTINGS_STORE_KEY_USER_SETTINGS, value: settingsToSave },
            }),
        onSuccess: (_, settingsSaved) => {
            // Only update serverSettings after successful save. A null value means the session
            // was reset while this save was in flight, and the result must not restore it.
            setServerSettings(current => (current ? settingsSaved : current));
            saveInProgressRef.current = false;
        },
        onError: error => {
            console.error('Failed to save user settings to server:', error);
            saveInProgressRef.current = false;
        },
    });

    // Initialize settings from the first successful read of the server value after mount or
    // `resetServerSettings`. Until then `serverSettings` stays null, which stops the save effect
    // below from writing this browser's local copy over the stored value.
    useEffect(() => {
        if (serverSettings) {
            return;
        }
        if (serverSettingsLoaded) {
            // Consume the snapshot taken at a failed read, so that it only applies to this read
            const failedReadSnapshot = failedReadSnapshotRef.current;
            failedReadSnapshotRef.current = null;
            setSettingsInitializedAt(prev => Math.max(Date.now(), prev + 1));
            try {
                const serverSettingsData =
                    serverSettingsResponse?.getSettingsStoreValue as UserSettings | null;
                if (serverSettingsData) {
                    // Server has settings, use them. Changes made since a failed read are kept on top
                    // of the stored value; the save effect then saves the merged result.
                    // Authenticated server settings take precedence over the
                    // browser-detected initial language.
                    if (
                        typeof serverSettingsData.displayLanguage === 'string' &&
                        serverSettingsData.displayLanguage.length > 0
                    ) {
                        displayLanguageIsSavedRef.current = true;
                    }
                    const storedSettings: UserSettings = { ...defaultSettings, ...serverSettingsData };
                    const mergedSettings = failedReadSnapshot
                        ? mergeChangesSince(failedReadSnapshot, settings, storedSettings)
                        : storedSettings;
                    setSettings(mergedSettings);
                    setServerSettings(storedSettings);
                    setIsReady(true);
                } else {
                    // Server has no settings, use local settings. After a failed read, compare with the
                    // local copy as it was at the failure, so only changes made since then are saved.
                    setServerSettings(failedReadSnapshot ?? settings);
                    setIsReady(true);
                }
            } catch (e) {
                console.error('Failed to parse server settings:', e);
                setServerSettings(settings);
                setIsReady(true);
            }
            return;
        }
        // A FORBIDDEN read (no session yet) initializes nothing: login() re-reads the settings.
        // A signed-in user whose channel token grants no permissions gets FORBIDDEN too, and the
        // settings stay not ready until a later read succeeds, e.g. after a channel switch.
        if (serverSettingsErrored && !isForbiddenError(error)) {
            // The read won't retry (retry: false). Mark ready so consumers gating on
            // `settingsReady` don't hang forever, but leave `serverSettings` unset: the local
            // copy was never read from the server, so it must not be saved over the stored
            // value. A later successful read still initializes the settings.
            if (failedReadSnapshotRef.current === null) {
                failedReadSnapshotRef.current = settings;
            }
            setIsReady(true);
        }
    }, [
        serverSettings,
        serverSettingsLoaded,
        serverSettingsErrored,
        error,
        serverSettingsResponse,
        settings,
    ]);

    // Save settings to localStorage whenever they change. A browser-detected
    // display language is not saved as a preference, so it does not prevent
    // browser-language detection on the next visit or after logout.
    useEffect(() => {
        try {
            const settingsToStore = displayLanguageIsSavedRef.current
                ? settings
                : { ...settings, displayLanguage: undefined };
            localStorage.setItem(LS_KEY_USER_SETTINGS, JSON.stringify(settingsToStore));
        } catch (e) {
            console.error('Failed to save user settings to localStorage', e);
        }
    }, [settings]);

    // Save to server when settings differ from server state
    useEffect(() => {
        if (settingsStoreIsAvailable && isReady && serverSettings && !saveInProgressRef.current) {
            const serverDiffers = JSON.stringify(serverSettings) !== JSON.stringify(settings);

            if (serverDiffers) {
                saveInProgressRef.current = true;
                saveToServerMutation.mutate(settings);
                // Don't update serverSettings here - wait for mutation success
            }
        }
    }, [settings, serverSettings, isReady, saveToServerMutation]);

    // Invalidate all queries when content language changes
    useEffect(() => {
        if (queryClient && settings.contentLanguage !== previousContentLanguage.current) {
            void queryClient.invalidateQueries();
            previousContentLanguage.current = settings.contentLanguage;
        }
    }, [settings.contentLanguage, queryClient]);

    // Settings updaters
    const updateSetting = <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
        setSettings(prev => ({ ...prev, [key]: value }));
    };

    const resetServerSettings = () => {
        failedReadSnapshotRef.current = null;
        setServerSettings(null);
        setIsReady(false);
        // Without the SettingsStore, the local copy is the only place the settings are kept
        if (settingsStoreIsAvailable) {
            // Revert to the browser-detected initial language rather than a
            // hardcoded default, and do not persist it as a saved preference:
            // the sign-in page after logout uses the same language detection
            // as a fresh browser.
            displayLanguageIsSavedRef.current = false;
            setSettings({
                ...defaultSettings,
                displayLanguage: initialDisplayLanguage ?? defaultSettings.displayLanguage,
            });
        }
    };

    const contextValue: UserSettingsContextType = {
        settingsStoreIsAvailable,
        settingsReady: isReady || !settingsStoreIsAvailable,
        settingsInitializedAt,
        settings,
        resetServerSettings,
        setDisplayLanguage: language => {
            displayLanguageIsSavedRef.current = true;
            updateSetting('displayLanguage', language);
        },
        setDisplayLocale: locale => updateSetting('displayLocale', locale),
        setContentLanguage: language => updateSetting('contentLanguage', language),
        setTheme: theme => updateSetting('theme', theme),
        setDisplayUiExtensionPoints: display => updateSetting('displayUiExtensionPoints', display),
        setMainNavExpanded: expanded => updateSetting('mainNavExpanded', expanded),
        setActiveChannelId: channelId => updateSetting('activeChannelId', channelId),
        setDevMode: devMode => updateSetting('devMode', devMode),
        setHasSeenOnboarding: hasSeen => updateSetting('hasSeenOnboarding', hasSeen),
        setTableSettings: (tableId, key, value) => {
            setSettings(prev => ({
                ...prev,
                tableSettings: {
                    ...prev.tableSettings,
                    [tableId]: { ...(prev.tableSettings?.[tableId] || {}), [key]: value },
                },
            }));
        },
        setWidgetLayout: layoutConfig => updateSetting('widgetLayout', layoutConfig),
        saveWidgetInstanceLayouts: (layouts, loadedWidgetIds) => {
            setSettings(prev => {
                const loaded = new Set(loadedWidgetIds);
                const prevById = new Map(
                    (prev.widgetInstances ?? []).map(instance => [instance.instanceId, instance]),
                );
                // Instances for loaded widgets are fully replaced by `layouts`, so one removed
                // in the editor is dropped rather than resurrected on the next reload. Instances
                // for widgets not loaded (e.g. permission-filtered) are preserved untouched.
                const preserved = (prev.widgetInstances ?? []).filter(
                    instance => !loaded.has(instance.widgetId),
                );
                const merged = layouts.map(item => ({
                    instanceId: item.instanceId,
                    widgetId: item.widgetId,
                    layout: item.layout,
                    // Draft config is authoritative; fall back to the persisted config only
                    // when the caller supplies none (e.g. a never-saved instance).
                    config: item.config ?? prevById.get(item.instanceId)?.config,
                }));
                return { ...prev, widgetInstances: [...preserved, ...merged] };
            });
        },
        updateWidgetInstanceConfig: ({ instanceId, widgetId, layout, config }) => {
            setSettings(prev => {
                const instances = [...(prev.widgetInstances ?? [])];
                const index = instances.findIndex(instance => instance.instanceId === instanceId);
                if (index >= 0) {
                    // Preserve the existing layout; only the config changes here.
                    instances[index] = { ...instances[index], config };
                } else {
                    instances.push({ instanceId, widgetId, layout, config });
                }
                return { ...prev, widgetInstances: instances };
            });
        },
        setHiddenWidgets: widgetIds => updateSetting('hiddenWidgets', widgetIds),
    };

    return <UserSettingsContext.Provider value={contextValue}>{children}</UserSettingsContext.Provider>;
};

function logSettingsStoreWarning() {
    // eslint-disable-next-line no-console
    console.warn(
        [
            `User settings could not be fetched from the Vendure server.`,
            `This suggests that the DashboardPlugin is not configured.`,
            `Check your VendureConfig and ensure the DashboardPlugin is in your plugins array.`,
            ``,
            `By setting up the DashboardPlugin, you can take advantage of:`,
            ` - Persisted settings across browsers and devices`,
            ` - Saved views on list pages`,
            ` - Metrics on the Insights page`,
            ``,
            `https://docs.vendure.io/reference/core-plugins/dashboard-plugin/`,
        ].join('\n'),
    );
}
