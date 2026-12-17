import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { FieldError, FieldLegend, FieldSet } from '@/vdb/components/ui/field.js';
import { Form } from '@/vdb/components/ui/form.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Spinner } from '@/vdb/components/ui/spinner.js';
import { graphql, ResultOf, VariablesOf } from '@/vdb/graphql/graphql.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { z, zodResolver } from '@/vdb/lib/zod.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { createProductOptionDocument } from '../products.graphql.js';

import { ProductOptionSelect } from './product-option-select.js';
import { useVariantPricing } from './use-variant-pricing.js';
import {
    buildVariantPriceAndStock,
    isValidStockOnHand,
    STOCK_ON_HAND_ERROR,
    VariantDraftReset,
    VariantPriceCurrencyPicker,
    VariantPriceInput,
} from './variant-generation-fields.js';

const getProductOptionGroupsDocument = graphql(`
    query GetProductOptionGroups($productId: ID!) {
        product(id: $productId) {
            id
            name
            optionGroups {
                id
                code
                name
                options {
                    id
                    code
                    name
                }
            }
            variants {
                id
                name
                sku
                options {
                    id
                    code
                    name
                    groupId
                }
            }
        }
    }
`);

const formSchema = z.object({
    name: z.string().min(1, 'Name is required'),
    sku: z.string().min(1, 'SKU is required'),
    price: z.string(),
    stockOnHand: z.string().refine(isValidStockOnHand, STOCK_ON_HAND_ERROR),
    options: z.record(z.string(), z.string()),
});

type FormValues = z.infer<typeof formSchema>;

export function AddProductVariantDialog({
    productId,
    onSuccess,
}: {
    productId: string;
    onSuccess?: () => void;
}) {
    const [open, setOpen] = useState(false);
    // The page's scope, such as the Store of the product page's link
    const scopedApi = useScopedApi();
    const localQueryKey = useLocalScope()?.queryKey;

    const { data: productData } = useQuery({
        queryKey: ['productOptionGroups', productId, localQueryKey],
        queryFn: () => scopedApi.query(getProductOptionGroupsDocument, { productId }),
    });

    if (!productData?.product) return null;

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button variant="outline" />}>
                <Plus className="mr-2 h-4 w-4" />
                <Trans>Add variant</Trans>
            </DialogTrigger>
            <DialogContent showCloseButton>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Add product variant</Trans>
                    </DialogTitle>
                    <DialogDescription className="sr-only">
                        <Trans>Create a new product variant with options, pricing, and stock</Trans>
                    </DialogDescription>
                </DialogHeader>
                <AddProductVariantForm
                    productId={productId}
                    onCreated={() => {
                        setOpen(false);
                        onSuccess?.();
                    }}
                />
            </DialogContent>
        </Dialog>
    );
}

// The dialog content mounts on each open, so every open starts with a new form.
function AddProductVariantForm({ productId, onCreated }: { productId: string; onCreated: () => void }) {
    const { market, store } = useScope();
    const defaultLanguageCode = market?.defaultLanguageCode ?? store?.defaultLanguageCode ?? 'en';
    const pricing = useVariantPricing(productId);
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const localQueryKey = useLocalScope()?.queryKey;
    const [duplicateVariantError, setDuplicateVariantError] = useState<string | null>(null);
    const [nameTouched, setNameTouched] = useState(false);

    // Reload the product on every open and show the form only once the reload is back.
    // Fields rendered from the cached copy can include an option group the page has removed.
    const {
        data: productData,
        refetch,
        isFetchedAfterMount,
    } = useQuery({
        queryKey: ['productOptionGroups', productId, localQueryKey],
        queryFn: () => scopedApi.query(getProductOptionGroupsDocument, { productId }),
        refetchOnMount: 'always',
    });

    const form = useForm<FormValues>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            name: '',
            sku: '',
            price: '',
            stockOnHand: '',
            options: {},
        },
    });

    const checkForDuplicateVariant = useCallback(
        (values: FormValues) => {
            if (!productData?.product) return;

            // Without option groups every variant has the same empty combination, so there is
            // nothing to collide over.
            if (productData.product.optionGroups.length === 0) {
                setDuplicateVariantError(null);
                return;
            }

            const newOptionIds = Object.values(values.options).sort((a, b) => a.localeCompare(b));
            if (newOptionIds.length !== productData.product.optionGroups.length) {
                setDuplicateVariantError(null);
                return;
            }

            const existingVariant = productData.product.variants.find(variant => {
                const variantOptionIds = variant.options
                    .map(opt => opt.id)
                    .sort((a, b) => a.localeCompare(b));
                return JSON.stringify(variantOptionIds) === JSON.stringify(newOptionIds);
            });

            if (existingVariant) {
                setDuplicateVariantError(
                    `A variant with these options already exists: ${existingVariant.name} (${existingVariant.sku})`,
                );
            } else {
                setDuplicateVariantError(null);
            }
        },
        [productData?.product],
    );

    const generateNameFromOptions = useCallback(
        (values: FormValues) => {
            if (!productData?.product?.name || nameTouched) return;
            if (productData.product.optionGroups.length === 0) return;

            const selectedOptions = Object.entries(values.options)
                .map(([groupId, optionId]) => {
                    const group = productData.product?.optionGroups.find(g => g.id === groupId);
                    const option = group?.options.find(o => o.id === optionId);
                    return option?.name;
                })
                .filter(Boolean);

            if (selectedOptions.length === productData.product.optionGroups.length) {
                const newName = `${productData.product.name} ${selectedOptions.join(' ')}`;
                form.setValue('name', newName, { shouldDirty: true });
            }
        },
        [productData?.product, nameTouched, form],
    );

    // Watch for changes in options to check for duplicates and update name
    const options = form.watch('options');
    useEffect(() => {
        checkForDuplicateVariant(form.getValues());
        generateNameFromOptions(form.getValues());
    }, [JSON.stringify(options), checkForDuplicateVariant, generateNameFromOptions, form]);

    const createProductVariantMutation = useMutation({
        mutationFn: pricing.createVariants,
        onSuccess: () => {
            toast.success(t`Successfully created product variant`);
            onCreated();
        },
        onError: error => {
            toast.error(t`Failed to create product variant`, {
                description:
                    getUserFacingErrorMessage(error) ?? t`Check the SKU, price and stock, then try again.`,
            });
        },
    });

    const createProductOptionMutation = useMutation({
        mutationFn: scopedApi.mutate(createProductOptionDocument),
        onSuccess: (
            result: ResultOf<typeof createProductOptionDocument>,
            variables: VariablesOf<typeof createProductOptionDocument>,
        ) => {
            if (result?.createProductOption) {
                // Update the form with the new option
                const currentOptions = form.getValues('options');
                form.setValue('options', {
                    ...currentOptions,
                    [variables.input.productOptionGroupId]: result.createProductOption.id,
                });
                // Refetch product data to get the new option
                refetch();
            }
        },
    });

    const onSubmit = useCallback(
        (values: FormValues) => {
            if (!productData?.product) return;
            if (duplicateVariantError || !pricing.canCreate || createProductVariantMutation.isPending) return;

            createProductVariantMutation.mutate({
                input: [
                    {
                        productId,
                        sku: values.sku,
                        ...buildVariantPriceAndStock(
                            { price: values.price, stock: values.stockOnHand },
                            pricing,
                        ),
                        optionIds: Object.values(values.options),
                        translations: [
                            {
                                languageCode: defaultLanguageCode,
                                name: values.name,
                            },
                        ],
                    },
                ],
            });
        },
        [
            createProductVariantMutation,
            productData?.product,
            duplicateVariantError,
            productId,
            defaultLanguageCode,
            pricing,
        ],
    );

    if (!isFetchedAfterMount || !productData?.product) {
        return (
            <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Spinner />
            </div>
        );
    }

    return (
        <Form {...form}>
            <form
                onSubmit={e => {
                    e.stopPropagation();
                    form.handleSubmit(onSubmit)(e);
                }}
                className="space-y-4"
            >
                <FieldSet>
                    {(productData?.product?.optionGroups.length ?? 0) > 0 && (
                        <FieldLegend variant="label">
                            <Trans>Product options</Trans>
                        </FieldLegend>
                    )}
                    <div className="grid grid-cols-2 gap-4">
                        {productData?.product?.optionGroups.map(group => (
                            <ProductOptionSelect
                                key={group.id}
                                group={group}
                                value={form.watch(`options.${group.id}`)}
                                onChange={value => {
                                    form.setValue(`options.${group.id}`, value, {
                                        shouldDirty: true,
                                        shouldValidate: true,
                                    });
                                }}
                                onCreateOption={name => {
                                    createProductOptionMutation.mutate({
                                        input: {
                                            productOptionGroupId: group.id,
                                            code: name.toLowerCase().replace(/\s+/g, '-'),
                                            translations: [
                                                {
                                                    languageCode: defaultLanguageCode,
                                                    name,
                                                },
                                            ],
                                        },
                                    });
                                }}
                            />
                        ))}
                    </div>
                </FieldSet>
                <FormFieldWrapper
                    control={form.control}
                    name="name"
                    label={<Trans>Name</Trans>}
                    // Only typing stops the generated name. Focus alone does not, since this
                    // field takes focus when the form appears.
                    render={({ field }) => (
                        <Input
                            {...field}
                            autoFocus
                            onChange={e => {
                                field.onChange(e);
                                setNameTouched(true);
                            }}
                        />
                    )}
                />
                <FormFieldWrapper
                    control={form.control}
                    name="sku"
                    label={<Trans>SKU</Trans>}
                    render={({ field }) => <Input {...field} />}
                />
                <VariantPriceCurrencyPicker pricing={pricing} />
                <FormFieldWrapper
                    control={form.control}
                    name="price"
                    label={<Trans>Price</Trans>}
                    render={({ field }) => <VariantPriceInput {...field} currency={pricing.currencyCode} />}
                />
                {pricing.sendsStock && (
                    <FormFieldWrapper
                        control={form.control}
                        name="stockOnHand"
                        label={<Trans>Stock level</Trans>}
                        render={({ field }) => <Input type="number" min="0" step="1" {...field} />}
                    />
                )}
                <DialogFooter className="flex flex-col items-end gap-2">
                    {duplicateVariantError && <FieldError>{duplicateVariantError}</FieldError>}
                    <Button
                        type="submit"
                        disabled={
                            createProductVariantMutation.isPending ||
                            !!duplicateVariantError ||
                            !pricing.canCreate
                        }
                    >
                        <Trans>Create variant</Trans>
                    </Button>
                </DialogFooter>
            </form>
            <VariantDraftReset pricing={pricing} />
        </Form>
    );
}
