import { OverriddenFormComponent } from '@/vdb/framework/form-engine/overridden-form-component.js';
import { LocationWrapper } from '@/vdb/framework/layout-engine/location-wrapper.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { getLocaleFallbackPlaceholder } from '@/vdb/utils/get-locale-fallback-placeholder.js';
import { Trans } from '@lingui/react/macro';
import React, { useEffect, useMemo } from 'react';
import { Controller, ControllerProps, FieldPath, FieldValues, useFormContext } from 'react-hook-form';
import { Field, FieldDescription, FieldError, FieldLabel } from '../ui/field.js';
import { applyControlProps } from './apply-control-props.js';
import { FormFieldWrapper } from './form-field-wrapper.js';

export type TranslatableEntity = FieldValues & {
    translations?: Array<{ languageCode: string }> | null;
};

/**
 * @description
 * The props for the TranslatableFormField component.
 *
 * @docsCategory form-components
 * @docsPage TranslatableFormFieldWrapper
 * @since 3.4.0
 */
export type TranslatableFormFieldProps<TFieldValues extends TranslatableEntity | TranslatableEntity[]> = Omit<
    ControllerProps<TFieldValues>,
    'name'
> & {
    /**
     * @description
     * The label for the form field.
     */
    label?: React.ReactNode;
    /**
     * @description
     * The name of the form field.
     */
    name: TFieldValues extends TranslatableEntity
        ? keyof Omit<NonNullable<TFieldValues['translations']>[number], 'languageCode'>
        : TFieldValues extends TranslatableEntity[]
          ? keyof Omit<NonNullable<TFieldValues[number]['translations']>[number], 'languageCode'>
          : never;
};

export const TranslatableFormField = <
    TFieldValues extends TranslatableEntity | TranslatableEntity[] = TranslatableEntity,
>({
    name,
    label,
    ...props
}: TranslatableFormFieldProps<TFieldValues>) => {
    const { formatLanguageName } = useLocalFormat();
    const { contentLanguage } = useUserSettings().settings;
    const { watch } = useFormContext();
    const formValues = watch();
    const translations = Array.isArray(formValues) ? formValues?.[0]?.translations : formValues?.translations;
    const existingIndex = translations?.findIndex(
        (translation: any) => translation?.languageCode === contentLanguage,
    );
    const isNewTranslation = existingIndex === -1;
    const index = isNewTranslation ? translations?.length : existingIndex;
    if (index === undefined || index === -1) {
        return (
            <Field>
                {label && <FieldLabel>{label}</FieldLabel>}
                <div className="text-sm text-muted-foreground">
                    <Trans>No translation found for {formatLanguageName(contentLanguage)}</Trans>
                </div>
            </Field>
        );
    }
    const translationName = `translations.${index}.${String(name)}` as FieldPath<TFieldValues>;
    return (
        <TranslatableFieldController
            {...props}
            name={translationName}
            index={index}
            isNewTranslation={isNewTranslation}
            contentLanguage={contentLanguage}
        />
    );
};

const TranslatableFieldController = <TFieldValues extends TranslatableEntity | TranslatableEntity[]>({
    index,
    isNewTranslation,
    contentLanguage,
    ...props
}: Omit<ControllerProps<TFieldValues>, 'name'> & {
    name: FieldPath<TFieldValues>;
    index: number;
    isNewTranslation: boolean;
    contentLanguage: string;
}) => {
    const { setValue, getValues } = useFormContext();

    useEffect(() => {
        if (isNewTranslation) {
            const translations = getValues('translations') || [];
            const currentLangCode = translations[index]?.languageCode;
            if (currentLangCode !== contentLanguage) {
                setValue(`translations.${index}.languageCode`, contentLanguage, { shouldDirty: true });
            }
        }
    }, [isNewTranslation, index, contentLanguage, setValue, getValues]);

    return <Controller key={`${props.name}-${contentLanguage}`} {...props} />;
};

/**
 * `?translations=stacked` shows every language of a translated field at once, one under the other,
 * instead of the language that the content language picker selects.
 */
function isTranslationsStacked(): boolean {
    try {
        return new URLSearchParams(window.location.search).get('translations') === 'stacked';
    } catch {
        return false;
    }
}

/** Every translation of one field, each with its language name in front of it. */
function StackedTranslations({
    name,
    label,
    control,
    render,
    renderFormControl,
    translations,
}: Readonly<{
    name: string;
    label?: React.ReactNode;
    control: ControllerProps<any>['control'];
    render: ControllerProps<any>['render'];
    renderFormControl: boolean;
    translations: Array<{ languageCode: string }>;
}>) {
    const { formatLanguageName } = useLocalFormat();
    const labelId = `field-${name}-label`;
    return (
        <Field data-testid={`stacked-translations-${name}`}>
            {label && <FieldLabel id={labelId}>{label}</FieldLabel>}
            <div className="grid gap-2">
                {translations.map((translation, index) => {
                    const languageId = `field-${name}-${translation.languageCode}`;
                    return (
                        <div
                            key={translation.languageCode}
                            className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-3"
                        >
                            <span id={languageId} className="pt-2 text-sm text-muted-foreground">
                                {formatLanguageName(translation.languageCode)}
                            </span>
                            <Controller
                                control={control}
                                name={`translations.${index}.${name}`}
                                render={renderArgs => (
                                    <>
                                        {renderFormControl
                                            ? applyControlProps(render(renderArgs), {
                                                  'aria-labelledby': `${labelId} ${languageId}`,
                                              })
                                            : render(renderArgs)}
                                    </>
                                )}
                            />
                        </div>
                    );
                })}
            </div>
        </Field>
    );
}

export type TranslatableFormFieldWrapperProps<
    TFieldValues extends TranslatableEntity | TranslatableEntity[],
> = TranslatableFormFieldProps<TFieldValues> &
    Omit<React.ComponentProps<typeof FormFieldWrapper<TFieldValues>>, 'name'>;

/**
 * @description
 * This is the equivalent of the {@link FormFieldWrapper} component, but for translatable fields.
 *
 * @example
 * ```tsx
 * <PageBlock column="main" blockId="main-form">
 *     <DetailFormGrid>
 *         <TranslatableFormFieldWrapper
 *             control={form.control}
 *             name="name"
 *             label={<Trans>Product name</Trans>}
 *             render={({ field }) => <Input {...field} />}
 *         />
 *         <TranslatableFormFieldWrapper
 *             control={form.control}
 *             name="slug"
 *             label={<Trans>Slug</Trans>}
 *             render={({ field }) => <Input {...field} />}
 *         />
 *     </DetailFormGrid>

 *     <TranslatableFormFieldWrapper
 *         control={form.control}
 *         name="description"
 *         label={<Trans>Description</Trans>}
 *         render={({ field }) => <RichTextInput {...field} />}
 *     />
 * </PageBlock>
 * ```
 *
 * @docsCategory form-components
 * @docsPage TranslatableFormFieldWrapper
 * @docsWeight 0
 * @since 3.4.0
 */
export const TranslatableFormFieldWrapper = <
    TFieldValues extends TranslatableEntity | TranslatableEntity[] = TranslatableEntity,
>({
    label,
    description,
    renderFormControl = true,
    ...controllerProps
}: TranslatableFormFieldWrapperProps<TFieldValues>) => {
    const { name, render, ...rest } = controllerProps;
    const { market, store } = useScope();
    const { contentLanguage } = useUserSettings().settings;
    const { watch } = useFormContext();
    const translations = watch('translations');
    const defaultLanguageCode = market?.defaultLanguageCode ?? store?.defaultLanguageCode;

    const fallbackPlaceholder = useMemo(
        () => getLocaleFallbackPlaceholder(translations, defaultLanguageCode, contentLanguage, String(name)),
        [translations, defaultLanguageCode, contentLanguage, name],
    );

    if (isTranslationsStacked() && translations?.length) {
        return (
            <LocationWrapper identifier={name as string}>
                <StackedTranslations
                    name={String(name)}
                    label={label}
                    control={rest.control as ControllerProps<any>['control']}
                    render={render as ControllerProps<any>['render']}
                    renderFormControl={renderFormControl}
                    translations={translations}
                />
            </LocationWrapper>
        );
    }

    return (
        <LocationWrapper identifier={name as string}>
            <TranslatableFormField
                {...rest}
                name={name}
                label={label}
                render={renderArgs => {
                    const { fieldState } = renderArgs;
                    const fieldId = `field-${String(name)}`;
                    const controlProps: Record<string, unknown> = {
                        id: fieldId,
                        'aria-invalid': fieldState.invalid || undefined,
                    };
                    if (fallbackPlaceholder) {
                        controlProps.placeholder = fallbackPlaceholder;
                    }
                    return (
                        <Field data-invalid={fieldState.invalid || undefined}>
                            {label && <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>}
                            <OverriddenFormComponent field={renderArgs.field} fieldName={name as string}>
                                {renderFormControl
                                    ? applyControlProps(render(renderArgs), controlProps)
                                    : render(renderArgs)}
                            </OverriddenFormComponent>
                            {description && <FieldDescription>{description}</FieldDescription>}
                            {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                        </Field>
                    );
                }}
            />
        </LocationWrapper>
    );
};
