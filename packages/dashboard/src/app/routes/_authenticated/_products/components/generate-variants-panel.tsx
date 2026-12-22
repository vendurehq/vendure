import { ConfirmationDialog } from '@/vdb/components/shared/confirmation-dialog.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Checkbox } from '@/vdb/components/ui/checkbox.js';
import { Form } from '@/vdb/components/ui/form.js';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/vdb/components/ui/input-group.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { zodResolver } from '@/vdb/lib/zod.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { ChevronLeft, Save, Search, SearchX } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';

import {
    generateVariantCombinations,
    OptionGroup,
} from '../../../../common/variants/variant-combinations.js';

import {
    buildCreateVariantInput,
    formatVariantOptionNames,
    useVariantGenerationDefaults,
    VariantGenerationFieldCells,
    VariantDraftReset,
    VariantPriceCurrencyPicker,
    variantGenerationFormSchema,
    VariantGenerationFormValues,
} from './variant-generation-fields.js';

export function GenerateVariantsPanel({
    productId,
    productName,
    optionGroups,
    onSuccess,
    onBack,
}: Readonly<{
    productId: string;
    productName: string;
    optionGroups: OptionGroup[];
    onSuccess?: () => void;
    onBack?: {
        handler: () => void;
        confirmation?: { title: string; description: string };
    };
}>) {
    const { t } = useLingui();
    const queryClient = useQueryClient();
    const { defaultLanguageCode, currencyCode, pricing } = useVariantGenerationDefaults(productId);

    const variants = useMemo(() => generateVariantCombinations(optionGroups), [optionGroups]);

    // For small products (few option-group combinations) the historical
    // "all variants enabled by default" workflow is convenient. For products
    // built on a shared option group with many values (the reporter's case in
    // OSS-531 — 129 colors), defaulting every variant on forces the user to
    // uncheck almost everything. Above the threshold we flip the default off
    // and let them check only the ones they want; the filter + master toggle
    // above the table make that workflow practical.
    const enableByDefault = variants.length <= 20;

    const form = useForm<VariantGenerationFormValues>({
        resolver: zodResolver(variantGenerationFormSchema),
        defaultValues: {
            variants: Object.fromEntries(
                variants.map(v => [v.id, { enabled: enableByDefault, sku: '', price: '', stock: '' }]),
            ),
        },
        mode: 'onChange',
    });

    const createVariantsMutation = useMutation({
        mutationFn: pricing.createVariants,
    });

    const handleCreateVariants = form.handleSubmit(async formValues => {
        if (!pricing.canCreate || createVariantsMutation.isPending) return;
        const variantsToCreate = variants
            .filter(v => formValues.variants[v.id]?.enabled)
            .map(v =>
                buildCreateVariantInput(formValues.variants[v.id], v, {
                    productId,
                    productName,
                    languageCode: defaultLanguageCode,
                    pricing,
                }),
            );

        if (variantsToCreate.length === 0) return;

        try {
            await createVariantsMutation.mutateAsync({ input: variantsToCreate });
            void queryClient.invalidateQueries({ queryKey: ['productStoreListings', productId] });
            toast.success(t`Successfully created variants`);
            onSuccess?.();
        } catch (error) {
            toast.error(t`Failed to create variants`, {
                description:
                    getUserFacingErrorMessage(error) ?? t`Check the SKUs, prices and stock, then try again.`,
            });
        }
    });

    const watchedVariants = useWatch({ control: form.control, name: 'variants' });
    const enabledCount = variants.filter(v => watchedVariants?.[v.id]?.enabled).length;

    const [filter, setFilter] = useState('');
    const debouncedFilter = useDebounce(filter, 300);
    const filteredVariants = useMemo(() => {
        if (!debouncedFilter) return variants;
        // Match both the displayed options ("Red / M") and the space-joined source name.
        const normalize = (s: string) =>
            s
                .toLowerCase()
                .replace(/\s*\/\s*/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
        const q = normalize(debouncedFilter);
        if (!q) return variants;
        return variants.filter(v => normalize(v.name).includes(q));
    }, [variants, debouncedFilter]);

    // Master toggle drives every variant currently visible after the filter,
    // not the whole list — so a user can scope a check/uncheck-all to e.g.
    // "Red" without losing their selections in other rows.
    const visibleEnabledCount = filteredVariants.filter(v => watchedVariants?.[v.id]?.enabled).length;
    const allVisibleEnabled = filteredVariants.length > 0 && visibleEnabledCount === filteredVariants.length;
    const someVisibleEnabled = visibleEnabledCount > 0;
    const handleToggleVisible = () => {
        const shouldEnable = !allVisibleEnabled;
        // Single setValue with the full record avoids N RHF subscriber updates
        // (the table has 129+ rows for shared option groups).
        const next = { ...(form.getValues('variants') ?? {}) };
        for (const v of filteredVariants) {
            next[v.id] = { ...next[v.id], enabled: shouldEnable };
        }
        form.setValue('variants', next, { shouldDirty: true });
    };

    const showVariantTools = variants.length > 1;
    const columnCount = (showVariantTools ? 4 : 2) + (pricing.sendsStock ? 1 : 0);
    const isFiltered = debouncedFilter.length > 0;

    return (
        <Form {...form}>
            <div className="space-y-4">
                {showVariantTools && (
                    <div className="flex items-center gap-3">
                        <InputGroup className="max-w-sm">
                            <InputGroupAddon>
                                <Search />
                            </InputGroupAddon>
                            <InputGroupInput
                                value={filter}
                                onChange={e => setFilter(e.target.value)}
                                placeholder={t`Filter variants...`}
                                data-testid="variant-filter-input"
                            />
                        </InputGroup>
                        <div className="text-sm text-muted-foreground">
                            {(() => {
                                // Hoist locals so Lingui extracts named placeholders
                                // (`{shown}`, `{total}`, `{selected}`) in the .po
                                // catalog instead of positional `{0}`, `{1}`, `{2}`.
                                const shown = filteredVariants.length;
                                const total = variants.length;
                                const selected = enabledCount;
                                return isFiltered ? (
                                    <Trans>
                                        Showing {shown} of {total} • {selected} selected
                                    </Trans>
                                ) : (
                                    <Trans>
                                        {selected} of {total} selected
                                    </Trans>
                                );
                            })()}
                        </div>
                    </div>
                )}
                <VariantPriceCurrencyPicker pricing={pricing} />
                <Table>
                    <TableHeader>
                        <TableRow>
                            {showVariantTools && (
                                <TableHead className="w-12">
                                    <Checkbox
                                        checked={allVisibleEnabled || someVisibleEnabled}
                                        indeterminate={someVisibleEnabled && !allVisibleEnabled}
                                        onCheckedChange={handleToggleVisible}
                                        disabled={filteredVariants.length === 0}
                                        aria-label={t`Toggle all visible variants`}
                                        data-testid="variant-toggle-all"
                                    />
                                </TableHead>
                            )}
                            {showVariantTools && (
                                <TableHead>
                                    <Trans>Variant</Trans>
                                </TableHead>
                            )}
                            <TableHead>
                                <Trans>SKU</Trans>
                            </TableHead>
                            <TableHead>
                                <Trans>Price</Trans>
                            </TableHead>
                            {pricing.sendsStock && (
                                <TableHead>
                                    <Trans>Stock on Hand</Trans>
                                </TableHead>
                            )}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {filteredVariants.length === 0 && (
                            <TableRow>
                                <TableCell colSpan={columnCount}>
                                    <EmptyState
                                        size="sm"
                                        icon={<SearchX />}
                                        title={<Trans>No variants match the current filter.</Trans>}
                                    />
                                </TableCell>
                            </TableRow>
                        )}
                        {filteredVariants.map(variant => {
                            const variantName = formatVariantOptionNames(variant);
                            return (
                                <TableRow key={variant.id}>
                                    {showVariantTools && (
                                        <TableCell>
                                            <Controller
                                                control={form.control}
                                                name={`variants.${variant.id}.enabled`}
                                                render={({ field }) => (
                                                    <Checkbox
                                                        aria-label={variantName}
                                                        checked={field.value}
                                                        onCheckedChange={field.onChange}
                                                    />
                                                )}
                                            />
                                        </TableCell>
                                    )}

                                    {showVariantTools && (
                                        <TableCell className="font-medium">{variantName}</TableCell>
                                    )}

                                    <VariantGenerationFieldCells
                                        control={form.control}
                                        variantId={variant.id}
                                        variantName={variantName}
                                        currency={currencyCode}
                                        showStock={pricing.sendsStock}
                                    />
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>

                <div className="flex justify-between items-center">
                    <div>
                        {onBack &&
                            (onBack.confirmation ? (
                                <ConfirmationDialog
                                    title={onBack.confirmation.title}
                                    description={onBack.confirmation.description}
                                    onConfirm={onBack.handler}
                                >
                                    <Button type="button" variant="outline">
                                        <ChevronLeft data-icon="inline-start" />
                                        <Trans>Back</Trans>
                                    </Button>
                                </ConfirmationDialog>
                            ) : (
                                <Button type="button" variant="outline" onClick={onBack.handler}>
                                    <ChevronLeft data-icon="inline-start" />
                                    <Trans>Back</Trans>
                                </Button>
                            ))}
                    </div>
                    <Button
                        type="button"
                        onClick={handleCreateVariants}
                        disabled={
                            createVariantsMutation.isPending || enabledCount === 0 || !pricing.canCreate
                        }
                    >
                        <Save className="mr-2 h-4 w-4" />
                        {createVariantsMutation.isPending && <Trans>Creating...</Trans>}
                        {!createVariantsMutation.isPending && enabledCount === 1 && (
                            <Trans>Create variant</Trans>
                        )}
                        {!createVariantsMutation.isPending && enabledCount !== 1 && (
                            <Trans>Create {enabledCount} variants</Trans>
                        )}
                    </Button>
                </div>
            </div>
            <VariantDraftReset pricing={pricing} />
        </Form>
    );
}
