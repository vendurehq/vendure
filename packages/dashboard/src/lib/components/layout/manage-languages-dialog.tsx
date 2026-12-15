import { LanguageSelector } from '@/vdb/components/shared/language-selector.js';
import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Label } from '@/vdb/components/ui/label.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Separator } from '@/vdb/components/ui/separator.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql, VariablesOf } from '@/vdb/graphql/graphql.js';
import { schemaLanguageCodes as globalLanguageCodes } from '@/vdb/graphql/schema-enums.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useSortedLanguages } from '@/vdb/hooks/use-sorted-languages.js';
import { Trans } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Lock } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

const globalSettingsLanguagesDocument = graphql(`
    query GlobalSettingsLanguages {
        globalSettings {
            id
            availableLanguages
        }
    }
`);

const updateGlobalSettingsLanguagesDocument = graphql(`
    mutation UpdateGlobalSettingsLanguages($input: UpdateGlobalSettingsInput!) {
        updateGlobalSettings(input: $input) {
            __typename
            ... on GlobalSettings {
                id
                availableLanguages
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`);

const updateMarketLanguagesDocument = graphql(`
    mutation UpdateMarketLanguages($input: UpdateMarketInput!) {
        updateMarket(input: $input) {
            id
            code
            defaultLanguageCode
            availableLanguageCodes
        }
    }
`);

type UpdateMarketInput = VariablesOf<typeof updateMarketLanguagesDocument>['input'];

function sameLanguageList(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) {
        return false;
    }
    const sortedA = [...a].sort((x, y) => x.localeCompare(y));
    const sortedB = [...b].sort((x, y) => x.localeCompare(y));
    return sortedA.every((code, index) => code === sortedB[index]);
}

interface ManageLanguagesDialogProps {
    open: boolean;
    onClose: () => void;
}

export function ManageLanguagesDialog({ open, onClose }: ManageLanguagesDialogProps) {
    const { scope, market, refresh } = useScope();
    const { hasPermissions } = usePermissions();
    const queryClient = useQueryClient();

    const displayMarket = scope?.kind === 'GLOBAL' ? undefined : market;

    // Each label names its own control
    const globalLanguagesId = useId();
    const marketLanguagesId = useId();
    const defaultLanguageId = useId();

    // Permission checks
    // The global languages are part of GlobalSettings, which any administrator may read. Updating
    // them needs the permissions of updateGlobalSettings, which only a global role assignment
    // grants: UpdateGlobalSettings applies only globally, so UpdateSettings in a Store is not enough.
    const canReadGlobalSettings = hasPermissions(['ReadSettings']);
    const canUpdateGlobalSettings = hasPermissions(['UpdateSettings', 'UpdateGlobalSettings']);
    const canReadMarket = hasPermissions(['ReadSettings', 'ReadMarket']);
    const canUpdateMarket = hasPermissions(['UpdateSettings', 'UpdateMarket']);

    // State for managing changes
    const [globalLanguages, setGlobalLanguages] = useState<string[]>([]);
    const [marketLanguages, setMarketLanguages] = useState<string[]>([]);
    const [marketDefaultLanguage, setMarketDefaultLanguage] = useState<string>('');

    // Map and sort market languages by their formatted names
    const sortedMarketLanguages = useSortedLanguages(marketLanguages || []);

    // Queries
    const {
        data: globalSettingsData,
        fetchStatus: globalSettingsFetchStatus,
        refetch: refetchGlobalSettings,
    } = useQuery({
        queryKey: ['globalSettings', 'languages'],
        queryFn: () => api.query(globalSettingsLanguagesDocument),
        enabled: open && canReadGlobalSettings,
    });
    // Also true while "Try again" runs after a failure
    const globalSettingsLoading = !globalSettingsData && globalSettingsFetchStatus !== 'idle';

    // Mutations
    const updateGlobalSettingsMutation = useMutation({
        mutationFn: (input: { availableLanguages: string[] }) =>
            api.mutate(updateGlobalSettingsLanguagesDocument, { input }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['globalSettings'] });
            queryClient.invalidateQueries({ queryKey: ['getServerConfig'] });
            toast.success('Global language settings updated successfully');
        },
        onError: (error: any) => {
            toast.error(`Failed to update global settings: ${error.message}`);
        },
    });

    const updateMarketMutation = useMutation({
        mutationFn: (input: UpdateMarketInput) => api.mutate(updateMarketLanguagesDocument, { input }),
        onSuccess: () => {
            refresh();
            queryClient.invalidateQueries({ queryKey: ['storeMarkets'] });
            queryClient.invalidateQueries({ queryKey: ['markets'] });
            toast.success('Language settings updated successfully');
        },
        onError: (error: any) => {
            toast.error(`Failed to update market settings: ${error.message}`);
        },
    });

    // Initialize the global languages when the dialog opens or they arrive. displayMarket is a
    // deliberate dependency: a Market change starts them over too, so that an unsaved global edit
    // is not saved from the context of another Market.
    useEffect(() => {
        if (open && globalSettingsData) {
            setGlobalLanguages(globalSettingsData.globalSettings.availableLanguages || []);
        }
    }, [open, globalSettingsData, displayMarket]);

    // Initialize the Market languages when the dialog opens or the Market changes, and not when the
    // global languages arrive: that would reset a Market edit made while they loaded.
    useEffect(() => {
        if (open && displayMarket) {
            setMarketLanguages(displayMarket.availableLanguageCodes || []);
            setMarketDefaultLanguage(displayMarket.defaultLanguageCode || '');
        }
    }, [open, displayMarket]);

    const handleGlobalLanguagesChange = (newLanguages: string[]) => {
        setGlobalLanguages(newLanguages);

        // Remove market languages that are no longer in global languages
        const updatedMarketLanguages = marketLanguages.filter(lang => newLanguages.includes(lang));
        setMarketLanguages(updatedMarketLanguages);

        // If the default language is no longer available, reset it
        if (!newLanguages.includes(marketDefaultLanguage)) {
            setMarketDefaultLanguage(updatedMarketLanguages[0] || '');
        }
    };

    const handleMarketLanguagesChange = (newLanguages: string[]) => {
        setMarketLanguages(newLanguages);

        // If the default language is no longer available, reset it
        if (!newLanguages.includes(marketDefaultLanguage)) {
            setMarketDefaultLanguage(newLanguages[0] || '');
        }
    };

    const handleSave = async () => {
        const promises = [];

        // Update global settings if changed and permissions allow
        if (canUpdateGlobalSettings && globalSettingsData) {
            const currentGlobalLanguages = globalSettingsData.globalSettings.availableLanguages || [];
            if (!sameLanguageList(currentGlobalLanguages, globalLanguages)) {
                promises.push(
                    updateGlobalSettingsMutation.mutateAsync({ availableLanguages: globalLanguages }),
                );
            }
        }

        // Update market settings if changed and permissions allow
        if (canUpdateMarket && displayMarket) {
            const currentMarketLanguages = displayMarket.availableLanguageCodes || [];
            const currentMarketDefault = displayMarket.defaultLanguageCode || '';

            const languagesChanged = !sameLanguageList(currentMarketLanguages, marketLanguages);
            const defaultChanged = currentMarketDefault !== marketDefaultLanguage;

            if (languagesChanged || defaultChanged) {
                promises.push(
                    updateMarketMutation.mutateAsync({
                        id: displayMarket.id,
                        availableLanguageCodes:
                            marketLanguages as UpdateMarketInput['availableLanguageCodes'],
                        defaultLanguageCode:
                            marketDefaultLanguage as UpdateMarketInput['defaultLanguageCode'],
                    }),
                );
            }
        }

        try {
            await Promise.all(promises);
            onClose();
        } catch {
            // Error handling is done in mutation callbacks
        }
    };

    const hasChanges = () => {
        if (globalSettingsData && canUpdateGlobalSettings) {
            const currentGlobal = globalSettingsData.globalSettings.availableLanguages || [];
            if (!sameLanguageList(currentGlobal, globalLanguages)) {
                return true;
            }
        }

        if (displayMarket && canUpdateMarket) {
            const currentMarketLangs = displayMarket.availableLanguageCodes || [];
            const currentMarketDefault = displayMarket.defaultLanguageCode || '';

            return (
                !sameLanguageList(currentMarketLangs, marketLanguages) ||
                currentMarketDefault !== marketDefaultLanguage
            );
        }

        return false;
    };

    const isLoading = updateGlobalSettingsMutation.isPending || updateMarketMutation.isPending;

    return (
        <Dialog open={open} onOpenChange={onClose}>
            <DialogContent size="lg" className="max-h-[80vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Manage Languages</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>Configure available languages for your Stores</Trans>
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-6">
                    {/* Global Settings Section */}
                    <div>
                        <div className="flex items-center gap-2 mb-3">
                            <h3 className="text-style-card-title">
                                <Trans>Global Languages</Trans>
                            </h3>
                            {!canReadGlobalSettings && <Lock className="h-4 w-4 text-muted-foreground" />}
                        </div>

                        {!canReadGlobalSettings ? (
                            <div className="flex items-center gap-2 p-3 bg-muted rounded-md">
                                <AlertCircle className="h-4 w-4 text-muted-foreground" />
                                <span className="text-sm text-muted-foreground">
                                    <Trans>You don't have permission to view global language settings</Trans>
                                </span>
                            </div>
                        ) : globalSettingsLoading ? (
                            <LoadingState
                                variant="spinner"
                                label={<Trans>Loading global settings...</Trans>}
                            />
                        ) : !globalSettingsData ? (
                            <ErrorState
                                size="sm"
                                title={<Trans>Failed to load global settings</Trans>}
                                onRetry={() => refetchGlobalSettings()}
                            />
                        ) : (
                            <div className="space-y-2">
                                <Label htmlFor={globalLanguagesId}>
                                    <Trans>Select Available Languages</Trans>
                                </Label>
                                <LanguageSelector
                                    id={globalLanguagesId}
                                    value={globalLanguages}
                                    onChange={handleGlobalLanguagesChange}
                                    multiple={true}
                                    availableLanguageCodes={globalLanguageCodes}
                                    disabled={!canUpdateGlobalSettings}
                                />
                                <p className="text-xs text-muted-foreground">
                                    <Trans>These languages will be available for all Stores to use</Trans>
                                </p>
                            </div>
                        )}
                    </div>

                    {displayMarket && (
                        <>
                            <Separator />

                            {/* Market Settings Section */}
                            <div>
                                <div className="flex items-center gap-2 mb-3">
                                    <h3 className="text-style-card-title">
                                        <Trans>Market Languages</Trans> -{' '}
                                        <StoreCodeLabel code={displayMarket.code} />
                                    </h3>
                                    {!canReadMarket && <Lock className="h-4 w-4 text-muted-foreground" />}
                                </div>

                                {!canReadMarket ? (
                                    <div className="flex items-center gap-2 p-3 bg-muted rounded-md">
                                        <AlertCircle className="h-4 w-4 text-muted-foreground" />
                                        <span className="text-sm text-muted-foreground">
                                            <Trans>You don't have permission to view market settings</Trans>
                                        </span>
                                    </div>
                                ) : (
                                    <div className="space-y-4">
                                        <div className="space-y-2">
                                            <Label
                                                htmlFor={marketLanguagesId}
                                                className="text-sm font-medium"
                                            >
                                                <Trans>Available Languages</Trans>
                                            </Label>
                                            <LanguageSelector
                                                id={marketLanguagesId}
                                                value={marketLanguages}
                                                onChange={handleMarketLanguagesChange}
                                                multiple={true}
                                                availableLanguageCodes={globalLanguages}
                                                disabled={!canUpdateMarket}
                                            />
                                            {!globalSettingsData ? null : globalLanguages.length === 0 ? (
                                                <p className="text-xs text-muted-foreground">
                                                    <Trans>No global languages configured</Trans>
                                                </p>
                                            ) : (
                                                <p className="text-xs text-muted-foreground">
                                                    <Trans>
                                                        Select from globally available languages for this
                                                        market
                                                    </Trans>
                                                </p>
                                            )}
                                        </div>

                                        {sortedMarketLanguages.length > 0 && (
                                            <div>
                                                <Label
                                                    htmlFor={defaultLanguageId}
                                                    className="text-sm font-medium mb-2 block"
                                                >
                                                    <Trans>Default Language</Trans>
                                                </Label>
                                                <Select
                                                    items={Object.fromEntries(
                                                        sortedMarketLanguages.map(({ code, label }) => [
                                                            code,
                                                            `${label} (${code.toUpperCase()})`,
                                                        ]),
                                                    )}
                                                    value={marketDefaultLanguage}
                                                    onValueChange={value => {
                                                        if (value != null) setMarketDefaultLanguage(value);
                                                    }}
                                                    disabled={!canUpdateMarket}
                                                >
                                                    <SelectTrigger
                                                        id={defaultLanguageId}
                                                        className="w-[200px]"
                                                    >
                                                        <SelectValue placeholder="Select default language" />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        {sortedMarketLanguages.map(({ code, label }) => (
                                                            <SelectItem key={code} value={code}>
                                                                {label} ({code.toUpperCase()})
                                                            </SelectItem>
                                                        ))}
                                                    </SelectContent>
                                                </Select>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={isLoading}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button onClick={handleSave} disabled={!hasChanges() || isLoading}>
                        {isLoading ? <Trans>Saving...</Trans> : <Trans>Save Changes</Trans>}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
