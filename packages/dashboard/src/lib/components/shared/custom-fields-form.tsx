import { CustomFieldListInput } from '@/vdb/components/data-input/custom-field-list-input.js';
import { StructFormInput } from '@/vdb/components/data-input/struct-form-input.js';
import { StoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/vdb/components/ui/field.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/vdb/components/ui/tabs.js';
import { getInputComponent } from '@/vdb/framework/extension-api/input-component-extensions.js';
import { CustomFormComponent } from '@/vdb/framework/form-engine/custom-form-component.js';
import { ConfigurableFieldDef } from '@/vdb/framework/form-engine/form-engine-types.js';
import { toRelationIdValue } from '@/vdb/framework/form-engine/relation-id-value.js';
import { useTranslatedFieldInPageBlock } from '@/vdb/framework/layout-engine/page-block-provider.js';
import { useContentLanguages } from '@/vdb/hooks/use-content-languages.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useDefaultLanguageCode } from '@/vdb/hooks/use-default-language-code.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useStoreCount } from '@/vdb/hooks/use-store-count.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { customFieldConfigFragment } from '@/vdb/providers/server-config.js';
import { filterCustomFieldsByScope } from '@/vdb/utils/filter-custom-fields-by-scope.js';
import { getLocaleFallbackPlaceholder } from '@/vdb/utils/get-locale-fallback-placeholder.js';
import { isWithoutStore } from '@/vdb/utils/scope.js';
import { hasTranslatedCustomField } from '@/vdb/utils/translated-custom-fields.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { ResultOf } from 'gql.tada';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Control, Controller, ControllerFieldState, useFormContext } from 'react-hook-form';

import { FormControlAdapter } from '../../framework/form-engine/form-control-adapter.js';

import { applyControlProps } from './apply-control-props.js';
import { PickAStorePrompt } from './pick-a-store-prompt.js';
import { TranslatableFormField } from './translatable-form-field.js';

type CustomFieldConfig = Omit<ResultOf<typeof customFieldConfigFragment>, '__typename'>;

// The `control` of any react-hook-form form. Since react-hook-form 7.72.0 a form's `Control<T>`
// is not assignable to `Control<any, any>`. Typing every member as `any` keeps the check that
// the value is a control, and the type is still assignable to `Control<any>` where it is read.
type AnyFormControl = { [K in keyof Control<any, any, any>]: any };

interface CustomFieldsFormProps {
    entityType: string;
    control: AnyFormControl;
    formPathPrefix?: string;
    disabled?: boolean;
    /**
     * When true, the base data of the entity can't be edited in the active scope: only the
     * Store-scoped custom fields stay editable.
     */
    baseDataReadOnly?: boolean;
    /**
     * When true, a Store-scoped custom field which is disabled without a Store offers the Stores to
     * pick. Set it on the page of a saved record: picking a Store changes the scope of the page, so
     * for a new record it would also change where the record is created.
     */
    canPickStore?: boolean;
    /**
     * Shows only the custom fields of one scope. With `STORE`, the form holds the values of one
     * Store, which the page loads and saves itself, so the fields don't need a Store in the page's
     * scope.
     */
    fieldScope?: 'GLOBAL' | 'STORE';
}

export function CustomFieldsForm({
    entityType,
    control: formControl,
    formPathPrefix,
    disabled,
    baseDataReadOnly,
    canPickStore,
    fieldScope,
}: Readonly<CustomFieldsFormProps>) {
    // Custom field paths come from the server config at runtime, so they cannot be
    // checked against the form's field types.
    const control = formControl as Control<any>;
    const { t } = useLingui();
    const allCustomFields = useCustomFieldConfig(entityType);
    const customFields = useMemo(
        () => filterCustomFieldsByScope(allCustomFields, fieldScope),
        [allCustomFields, fieldScope],
    );
    // A tab that is not open unmounts its fields, so the block keeps its language select for them here
    useTranslatedFieldInPageBlock(hasTranslatedCustomField(customFields));

    const getCustomFieldBaseName = (fieldDef: CustomFieldConfig) => {
        if (fieldDef.type !== 'relation') {
            return fieldDef.name;
        }
        return fieldDef.list ? fieldDef.name + 'Ids' : fieldDef.name + 'Id';
    };

    const getCustomFieldPath = (name: string) =>
        formPathPrefix ? `${formPathPrefix}.customFields.${name}` : `customFields.${name}`;

    const getFieldName = (fieldDef: CustomFieldConfig) =>
        getCustomFieldPath(getCustomFieldBaseName(fieldDef));

    // For a readonly relation: the path of its related entity object(s), `customFields.<name>`
    const getReadonlyRelationValuePath = (fieldDef: CustomFieldConfig) =>
        fieldDef.type === 'relation' && fieldDef.readonly ? getCustomFieldPath(fieldDef.name) : undefined;

    const withoutStore = isWithoutStore(useScope()) && fieldScope !== 'STORE';
    const renderField = (fieldDef: CustomFieldConfig) => {
        const isStoreScoped = fieldDef.scope === 'STORE';
        const needsStore = isStoreScoped && withoutStore;
        return (
            <CustomFieldItem
                key={fieldDef.name}
                fieldDef={fieldDef}
                control={control}
                fieldName={getFieldName(fieldDef)}
                readonlyRelationValuePath={getReadonlyRelationValuePath(fieldDef)}
                disabled={disabled || needsStore || (baseDataReadOnly === true && !isStoreScoped)}
                storeNeededHint={
                    needsStore && !disabled && !fieldDef.readonly ? (
                        <StoreNeededHint canPickStore={canPickStore} />
                    ) : undefined
                }
            />
        );
    };

    // Group custom fields by tabs
    const groupedFields = useMemo(() => {
        if (!customFields) return [];

        const tabMap = new Map<string, CustomFieldConfig[]>();
        const defaultTabName = '__default_tab__';

        for (const field of customFields) {
            const tabName = field.ui?.tab ?? defaultTabName;
            if (tabMap.has(tabName)) {
                tabMap.get(tabName)?.push(field);
            } else {
                tabMap.set(tabName, [field]);
            }
        }

        return Array.from(tabMap.entries())
            .sort((a, b) => (a[0] === defaultTabName ? -1 : 1))
            .map(([tabName, customFields]) => ({
                tabName: tabName === defaultTabName ? 'general' : tabName,
                customFields,
            }));
    }, [customFields]);

    // Check if we should show tabs (more than one tab or at least one field has a tab)
    const shouldShowTabs = useMemo(() => {
        if (!customFields) return false;
        const hasTabbedFields = customFields.some(field => field.ui?.tab);
        return hasTabbedFields && groupedFields.length > 1;
    }, [customFields, groupedFields.length]);

    if (!shouldShowTabs) {
        // Single tab view - use the original grid layout
        return <div className="grid @md:grid-cols-2 gap-6">{customFields?.map(renderField)}</div>;
    }

    // Tabbed view
    return (
        <Tabs defaultValue={groupedFields[0]?.tabName} className="w-full">
            <ScrollableTabsList>
                {groupedFields.map(group => (
                    <TabsTrigger key={group.tabName} value={group.tabName} className="shrink-0">
                        {group.tabName === 'general' ? t`General` : group.tabName}
                    </TabsTrigger>
                ))}
            </ScrollableTabsList>
            {groupedFields.map(group => (
                <TabsContent key={group.tabName} value={group.tabName} className="mt-4">
                    <div className="grid @md:grid-cols-2 gap-6">{group.customFields.map(renderField)}</div>
                </TabsContent>
            ))}
        </Tabs>
    );
}

function ScrollableTabsList({ children }: Readonly<{ children: React.ReactNode }>) {
    const { t } = useLingui();
    const scrollRef = useRef<HTMLDivElement>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(false);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const updateScrollState = () => {
            const isRTL = getComputedStyle(el).direction === 'rtl';
            if (isRTL) {
                setCanScrollRight(el.scrollLeft < -1);
                setCanScrollLeft(Math.abs(el.scrollLeft) + el.clientWidth < el.scrollWidth - 1);
            } else {
                setCanScrollLeft(el.scrollLeft > 0);
                setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
            }
        };
        updateScrollState();
        const observer = new ResizeObserver(updateScrollState);
        observer.observe(el);
        el.addEventListener('scroll', updateScrollState, { passive: true });
        return () => {
            observer.disconnect();
            el.removeEventListener('scroll', updateScrollState);
        };
    }, []);

    const scroll = (direction: 'left' | 'right') => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollBy({ left: direction === 'left' ? -200 : 200, behavior: 'smooth' });
    };

    return (
        <div className="relative">
            {canScrollLeft && (
                <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => scroll('left')}
                    className="absolute start-0.5 top-1/2 z-10 -translate-y-1/2"
                    aria-label={t`Scroll tabs left`}
                >
                    <ChevronLeft />
                </Button>
            )}
            <TabsList
                ref={scrollRef}
                className="h-auto w-full min-w-0 justify-start overflow-x-auto overflow-y-hidden scrollbar-none"
            >
                {children}
            </TabsList>
            {canScrollRight && (
                <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => scroll('right')}
                    className="absolute end-0.5 top-1/2 z-10 -translate-y-1/2"
                    aria-label={t`Scroll tabs right`}
                >
                    <ChevronRight />
                </Button>
            )}
        </div>
    );
}
interface CustomFieldItemProps {
    fieldDef: ConfigurableFieldDef;
    control: Control<any>;
    fieldName: string;
    /**
     * For a readonly relation field: the form path of its related entity object(s).
     */
    readonlyRelationValuePath?: string;
    disabled?: boolean;
    /** Shown below a Store-scoped field which is disabled because the page works without a Store. */
    storeNeededHint?: React.ReactNode;
}

function CustomFieldItem({
    fieldDef,
    control,
    fieldName,
    readonlyRelationValuePath,
    disabled,
    storeNeededHint,
}: Readonly<CustomFieldItemProps>) {
    const {
        settings: { displayLanguage },
    } = useUserSettings();
    // The page's content language, whose translation the locale fields edit
    const { contentLanguage } = useContentLanguages();
    const { watch } = useFormContext();
    const translations = watch('translations');
    const defaultLanguageCode = useDefaultLanguageCode();

    const getTranslation = (
        input: string | Array<{ languageCode: string; value: string }> | null | undefined,
    ) => {
        if (typeof input === 'string') {
            return input;
        }
        return input?.find(t => t.languageCode === displayLanguage)?.value;
    };
    const hasCustomFormComponent = fieldDef.ui?.component;
    const isLocaleField = fieldDef.type === 'localeString' || fieldDef.type === 'localeText';
    const customInputComponentId =
        typeof fieldDef.ui?.component === 'string' ? fieldDef.ui.component : undefined;
    const inputComponent = getInputComponent(customInputComponentId);
    const shouldBeFullWidth =
        fieldDef.ui?.fullWidth === true || inputComponent?.metadata?.isFullWidth === true;
    const containerClassName = shouldBeFullWidth ? 'col-span-2' : '';
    const isReadonly = (fieldDef as CustomFieldConfig).readonly ?? false;

    // A readonly relation has no `<name>Id(s)` in the form values, because readonly custom fields are
    // not in the input types, so its value is taken from its related entity object(s). Every input
    // receives the id(s); a custom component also receives the object(s) as `relatedEntity`.
    const isReadonlyRelation = readonlyRelationValuePath != null;
    const relatedEntity = isReadonlyRelation ? watch(readonlyRelationValuePath) : undefined;
    const isListField = fieldDef.list ?? false;
    const readonlyRelationValue = toRelationIdValue(relatedEntity, isListField) ?? (isListField ? [] : null);
    const withReadonlyRelationValue = <F extends { value: unknown }>(field: F): F =>
        isReadonlyRelation ? { ...field, value: readonlyRelationValue } : field;

    const localeFallbackPlaceholder = useMemo(
        () =>
            isLocaleField
                ? getLocaleFallbackPlaceholder(
                      translations,
                      defaultLanguageCode,
                      contentLanguage,
                      `customFields.${fieldDef.name}`,
                  )
                : undefined,
        [isLocaleField, translations, defaultLanguageCode, contentLanguage, fieldDef.name],
    );

    // For locale fields, always use TranslatableFormField regardless of custom components
    if (isLocaleField) {
        return (
            <div className={containerClassName}>
                <TranslatableFormField
                    control={control}
                    name={fieldName}
                    disabled={disabled}
                    render={({ field, fieldState }) => {
                        const inputElement = hasCustomFormComponent ? (
                            <CustomFormComponent fieldDef={fieldDef} {...field} />
                        ) : (
                            <FormControlAdapter fieldDef={fieldDef} field={field} valueMode="native" />
                        );
                        return (
                            <CustomFieldFormItem
                                fieldDef={fieldDef}
                                getTranslation={getTranslation}
                                fieldPath={field.name}
                                fieldState={fieldState}
                            >
                                {localeFallbackPlaceholder
                                    ? applyControlProps(inputElement, {
                                          placeholder: localeFallbackPlaceholder,
                                      })
                                    : inputElement}
                            </CustomFieldFormItem>
                        );
                    }}
                />
            </div>
        );
    }

    // For non-locale fields with custom components
    if (hasCustomFormComponent) {
        return (
            <div className={containerClassName}>
                <Controller
                    control={control}
                    name={fieldName}
                    disabled={disabled}
                    render={({ field, fieldState }) => (
                        <CustomFieldFormItem
                            fieldDef={fieldDef}
                            getTranslation={getTranslation}
                            fieldPath={field.name}
                            fieldState={fieldState}
                            storeNeededHint={storeNeededHint}
                        >
                            <CustomFormComponent
                                fieldDef={fieldDef}
                                {...withReadonlyRelationValue(field)}
                                {...(isReadonlyRelation ? { relatedEntity } : {})}
                            />
                        </CustomFieldFormItem>
                    )}
                />
            </div>
        );
    }

    // For struct fields, use the special struct component
    if (fieldDef.type === 'struct') {
        const isList = fieldDef.list ?? false;

        // Handle struct lists - entire struct objects in a list
        if (isList) {
            return (
                <div className={containerClassName}>
                    <Controller
                        control={control}
                        name={fieldName}
                        disabled={disabled}
                        render={({ field, fieldState }) => (
                            <CustomFieldFormItem
                                fieldDef={fieldDef}
                                getTranslation={getTranslation}
                                fieldPath={field.name}
                                fieldState={fieldState}
                                storeNeededHint={storeNeededHint}
                            >
                                <CustomFieldListInput
                                    {...field}
                                    disabled={isReadonly || disabled}
                                    renderInput={(index, inputField) => (
                                        <StructFormInput {...inputField} fieldDef={fieldDef} />
                                    )}
                                    defaultValue={{}} // Empty struct object as default
                                />
                            </CustomFieldFormItem>
                        )}
                    />
                </div>
            );
        }

        // Handle single struct fields
        return (
            <div className={containerClassName}>
                <Controller
                    control={control}
                    name={fieldName}
                    disabled={disabled}
                    render={({ field, fieldState }) => (
                        <CustomFieldFormItem
                            fieldDef={fieldDef}
                            getTranslation={getTranslation}
                            fieldPath={field.name}
                            fieldState={fieldState}
                            storeNeededHint={storeNeededHint}
                        >
                            <StructFormInput {...field} fieldDef={fieldDef} />
                        </CustomFieldFormItem>
                    )}
                />
            </div>
        );
    }

    // For regular fields without custom components
    return (
        <div className={containerClassName}>
            <Controller
                control={control}
                name={fieldName}
                disabled={disabled}
                render={({ field, fieldState }) => (
                    <CustomFieldFormItem
                        fieldDef={fieldDef}
                        getTranslation={getTranslation}
                        fieldPath={field.name}
                        fieldState={fieldState}
                        storeNeededHint={storeNeededHint}
                    >
                        <FormControlAdapter
                            fieldDef={fieldDef}
                            field={withReadonlyRelationValue(field)}
                            valueMode="native"
                        />
                    </CustomFieldFormItem>
                )}
            />
        </div>
    );
}

interface CustomFieldFormItemProps {
    fieldDef: ConfigurableFieldDef;
    getTranslation: (
        input: string | Array<{ languageCode: string; value: string }> | null | undefined,
    ) => string | undefined;
    /**
     * The form control's path. The element id is built from this rather than from
     * the field's own name, because a page can render this form more than once —
     * the product variant page renders it per price — and the field's name would
     * then repeat down the page.
     */
    fieldPath: string;
    fieldState?: ControllerFieldState;
    storeNeededHint?: React.ReactNode;
    children: React.ReactNode;
}

function CustomFieldFormItem({
    fieldDef,
    getTranslation,
    fieldPath,
    fieldState,
    storeNeededHint,
    children,
}: Readonly<CustomFieldFormItemProps>) {
    const fieldId = `field-${fieldPath}`;
    const { store, isLoading } = useScope();
    const storeCount = useStoreCount();
    // A Store-scoped custom field holds a separate value in each Store, and the form shows and saves
    // the value of the active Store. Only worth saying when there is more than one Store.
    const showStoreScopedHint =
        'scope' in fieldDef && fieldDef.scope === 'STORE' && !!store && storeCount > 1;
    return (
        <Field data-invalid={fieldState?.invalid || undefined}>
            <FieldLabel htmlFor={fieldId}>{getTranslation(fieldDef.label) ?? fieldDef.name}</FieldLabel>
            {children}
            {getTranslation(fieldDef.description) && (
                <FieldDescription>{getTranslation(fieldDef.description)}</FieldDescription>
            )}
            {showStoreScopedHint && (
                <FieldDescription data-testid="store-scoped-hint">
                    <Trans>
                        Applies to <StoreCodeLabel code={store?.code} /> only. Each Store has its own value.
                    </Trans>
                </FieldDescription>
            )}
            {!isLoading && storeNeededHint}
            {fieldState?.invalid && <FieldError errors={[fieldState.error]} />}
        </Field>
    );
}

/**
 * Says how to set a Store-scoped custom field which is disabled without a Store, and offers the
 * Stores where {@link CustomFieldsFormProps.canPickStore} allows it.
 */
function StoreNeededHint({ canPickStore }: Readonly<{ canPickStore?: boolean }>) {
    const { isScopeFixed } = useScope();
    if (!canPickStore) {
        return (
            <FieldDescription data-testid="store-needed-hint">
                <Trans>Each Store has its own value. You can set it after you save.</Trans>
            </FieldDescription>
        );
    }
    if (isScopeFixed) {
        return (
            <FieldDescription data-testid="store-needed-hint">
                <Trans>Each Store has its own value. You can't edit it on this page.</Trans>
            </FieldDescription>
        );
    }
    return (
        <div data-testid="store-needed-hint">
            <PickAStorePrompt
                message={<Trans>Each Store has its own value. Pick a Store to edit it.</Trans>}
            />
        </div>
    );
}
