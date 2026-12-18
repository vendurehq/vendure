import { Button } from '@/vdb/components/ui/button.js';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/vdb/components/ui/input-group.js';
import { Spinner } from '@/vdb/components/ui/spinner.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled } from '@/vdb/framework/form-engine/utils.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useContentLanguages } from '@/vdb/hooks/use-content-languages.js';
import { cn } from '@/vdb/lib/utils.js';
import { z, type ZodObject } from '@/vdb/lib/zod.js';
import { i18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { Edit, Lock, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { get, useFormContext, useWatch } from 'react-hook-form';

const slugForEntityDocument = graphql(`
    query SlugForEntity($input: SlugForEntityInput!) {
        slugForEntity(input: $input)
    }
`);

function resolveWatchFieldPath(
    currentFieldName: string,
    watchFieldName: string,
    formValues: any,
    contentLanguage: string,
): string {
    const translationsMatch = currentFieldName.match(/^translations\.(\d+)\./);

    if (translationsMatch) {
        const index = translationsMatch[1];

        if (formValues?.translations?.[index]?.hasOwnProperty(watchFieldName)) {
            return `translations.${index}.${watchFieldName}`;
        }

        if (formValues?.hasOwnProperty(watchFieldName)) {
            return watchFieldName;
        }

        return `translations.${index}.${watchFieldName}`;
    }

    if (formValues?.translations && Array.isArray(formValues.translations)) {
        const translations = formValues.translations;
        const existingIndex = translations.findIndex(
            (translation: any) => translation?.languageCode === contentLanguage,
        );
        const index = existingIndex === -1 ? (translations.length > 0 ? 0 : -1) : existingIndex;

        if (index >= 0 && translations[index]?.hasOwnProperty(watchFieldName)) {
            return `translations.${index}.${watchFieldName}`;
        }
    }

    return watchFieldName;
}

/**
 * @description
 * Returns `schema` with the generated `code` field required.
 *
 * SlugInput only generates a value for a new record, and the value arrives after the debounced
 * lookup returns. Pages pass this to `extendSchema` while creating, so the form stays invalid — and
 * the Create button disabled — until the value arrives. Nothing is generated for an existing
 * record, so pages pass `undefined` there rather than blocking edits.
 *
 * @example
 * ```ts
 * extendSchema: creatingNewEntity ? requireGeneratedCode : undefined,
 * ```
 *
 * @docsCategory form-components
 * @docsPage SlugInput
 * @since 3.8.0
 */
export function requireGeneratedCode(schema: ZodObject<any>) {
    return schema.extend({
        // Like `@nonBlank` on the server, a whitespace-only code is rejected
        code: z.string().regex(/\S/, { message: i18n._(msg`This field is required`) }),
    });
}

/**
 * @description
 * Returns `schema` with the generated `slug` required on each translation row that has a name.
 * The rows seeded for the channel's other languages have no name, so they still pass.
 *
 * Used the same way as {@link requireGeneratedCode}, on pages whose slug lives on the translations.
 *
 * @example
 * ```ts
 * extendSchema: creatingNewEntity ? requireGeneratedSlug : undefined,
 * ```
 *
 * @docsCategory form-components
 * @docsPage SlugInput
 * @since 3.8.0
 */
export function requireGeneratedSlug(schema: ZodObject<any>) {
    return schema.superRefine((values, ctx) => {
        for (const [index, translation] of (values.translations ?? []).entries()) {
            if (translation?.name?.trim() && !translation.slug?.trim()) {
                ctx.addIssue({
                    code: 'custom',
                    path: ['translations', index, 'slug'],
                    message: i18n._(msg`This field is required`),
                });
            }
        }
    });
}

export interface SlugInputProps extends DashboardFormComponentProps {
    /**
     * @description
     * The name of the entity (e.g., 'Product', 'Collection')
     */
    entityName: string;
    /**
     * @description
     * The name of the field to check for uniqueness (e.g., 'slug', 'code')
     */
    fieldName: string;
    /**
     * @description
     * The name of the field to watch for changes (e.g., 'name', 'title', 'enabled').
     * The component automatically resolves whether this field exists in translations
     * or on the base entity. For translatable fields like 'name', it will watch
     * 'translations.X.name'. For non-translatable fields like 'enabled', it will
     * watch 'enabled' directly.
     */
    watchFieldName: string;
    /**
     * @description
     * Optional entity ID for updates (excludes from uniqueness check)
     */
    entityId?: string | number;
    /**
     * @description
     * Whether the input should start in readonly mode. Default: true
     */
    defaultReadonly?: boolean;

    /**
     * @description Class name for the <Input> component
     */
    className?: string;
}

/**
 * @description
 * A component for generating and displaying slugs based on a watched field.
 * The component watches a source field for changes, debounces the input,
 * and generates a unique slug via the Admin API. The slug is auto-generated while the
 * field's form default value is empty, which covers creating an entity and adding a new
 * language to an existing one. A field whose default value is already set keeps it when
 * the watched field changes; a regenerate button allows manual regeneration.
 * The input is readonly by default but can be made editable with a toggle button.
 *
 * The form must therefore hold the loaded entity in its default values, for example via
 * `useForm({ values })` or `reset()`. If the entity is loaded with `setValue()`, or the form
 * has no default values, an existing slug is overwritten when the watched field changes.
 *
 * @example
 * ```tsx
 * // In a TranslatableFormFieldWrapper context with translatable field
 * <SlugInput
 *     {...field}
 *     entityName="Product"
 *     fieldName="slug"
 *     watchFieldName="name" // Automatically resolves to "translations.X.name"
 *     entityId={productId}
 * />
 *
 * // In a TranslatableFormFieldWrapper context with non-translatable field
 * <SlugInput
 *     {...field}
 *     entityName="Product"
 *     fieldName="slug"
 *     watchFieldName="enabled" // Uses "enabled" directly (base entity field)
 *     entityId={productId}
 * />
 *
 * // For non-translatable entities
 * <SlugInput
 *     {...field}
 *     entityName="Channel"
 *     fieldName="code"
 *     watchFieldName="name" // Uses "name" directly
 *     entityId={channelId}
 * />
 * ```
 *
 * @docsCategory form-components
 * @docsPage SlugInput
 */
export function SlugInput({
    value,
    onChange,
    fieldDef,
    disabled,
    entityName,
    fieldName,
    watchFieldName,
    entityId,
    defaultReadonly = true,
    className,
    name,
    placeholder: externalPlaceholder,
    ...props
}: SlugInputProps & { placeholder?: string }) {
    const { t } = useLingui();
    const form = useFormContext();
    // The page's content language, whose translation the form edits
    const { contentLanguage } = useContentLanguages();
    const isFormReadonly = isFieldDisabled(disabled, fieldDef);
    const [isManuallyReadonly, setIsManuallyReadonly] = useState(defaultReadonly);
    const isReadonly = isFormReadonly || isManuallyReadonly;
    const toggleLabel = isManuallyReadonly ? t`Edit slug manually` : t`Generate slug automatically`;

    const actualWatchFieldName = resolveWatchFieldPath(
        name || '',
        watchFieldName,
        form?.getValues(),
        contentLanguage,
    );

    const watchedValue = useWatch({
        control: form?.control,
        name: actualWatchFieldName,
    });

    const watchFieldState = form.getFieldState(actualWatchFieldName);
    const debouncedWatchedValue = useDebounce(watchedValue, 500);
    // Generate while the field has no saved value: on create, or for a language added to an
    // existing entity. A field that already has one keeps it when the watched field changes.
    const hasSavedSlug = !!get(form.formState.defaultValues, name);
    const shouldAutoGenerate = isReadonly && !hasSavedSlug && watchFieldState.isDirty;
    const queryKey = ['slugForEntity', entityName, fieldName, debouncedWatchedValue, entityId];
    const enabled = !!debouncedWatchedValue && shouldAutoGenerate;
    const {
        data: generatedSlug,
        isLoading,
        refetch,
    } = useQuery({
        queryKey,
        queryFn: async () => {
            if (!debouncedWatchedValue) {
                return '';
            }
            const result = await api.query(slugForEntityDocument, {
                input: {
                    entityName,
                    fieldName,
                    inputValue: debouncedWatchedValue,
                    entityId: entityId?.toString(),
                },
            });

            return result.slugForEntity;
        },
        enabled,
    });

    useEffect(() => {
        if (shouldAutoGenerate && generatedSlug && generatedSlug !== value) {
            onChange?.(generatedSlug);
        }
    }, [generatedSlug, shouldAutoGenerate, value, onChange]);

    const toggleReadonly = () => {
        if (!isFormReadonly) {
            setIsManuallyReadonly(!isManuallyReadonly);
        }
    };

    const handleRegenerate = async () => {
        if (watchedValue) {
            const result = await refetch();
            if (result.data) {
                onChange?.(result.data);
            }
        }
    };

    const handleChange = (newValue: string) => {
        onChange?.(newValue);
    };

    const displayValue = shouldAutoGenerate && generatedSlug ? generatedSlug : value || '';
    const showLoading = isLoading && shouldAutoGenerate;

    return (
        <div className="relative flex items-center gap-2">
            <InputGroup className="flex-1">
                <InputGroupInput
                    value={displayValue}
                    onChange={e => handleChange(e.target.value)}
                    disabled={isFormReadonly}
                    readOnly={isReadonly}
                    placeholder={
                        isReadonly
                            ? value
                                ? t`Slug is set`
                                : externalPlaceholder || t`Slug will be generated automatically...`
                            : t`Enter slug manually`
                    }
                    className={cn((isReadonly || showLoading) && 'text-muted-foreground', className)}
                    {...props}
                />
                {showLoading && (
                    <InputGroupAddon align="inline-end">
                        <Spinner className="text-muted-foreground" />
                    </InputGroupAddon>
                )}
            </InputGroup>

            {!isFormReadonly && (
                <>
                    {isManuallyReadonly && value && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        onClick={handleRegenerate}
                                        className="shrink-0"
                                        aria-label={t`Regenerate slug from source field`}
                                        disabled={!watchedValue || isLoading}
                                    />
                                }
                            >
                                <RefreshCw className="h-4 w-4" />
                            </TooltipTrigger>
                            <TooltipContent>{t`Regenerate slug from source field`}</TooltipContent>
                        </Tooltip>
                    )}

                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    onClick={toggleReadonly}
                                    className="shrink-0"
                                    aria-label={toggleLabel}
                                />
                            }
                        >
                            {isManuallyReadonly ? <Edit className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
                        </TooltipTrigger>
                        <TooltipContent>{toggleLabel}</TooltipContent>
                    </Tooltip>
                </>
            )}
        </div>
    );
}
