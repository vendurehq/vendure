import { Badge } from '@/vdb/components/ui/badge.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Command,
    CommandEmpty,
    CommandInput,
    CommandItem,
    CommandList,
} from '@/vdb/components/ui/command.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { Form } from '@/vdb/components/ui/form.js';
import { ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/vdb/components/ui/tabs.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useDefaultLanguageCode } from '@/vdb/hooks/use-default-language-code.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { zodResolver } from '@/vdb/lib/zod.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useDebounce } from '@uidotdev/usehooks';
import { Check, Link, Plus, Save } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { optionGroupListDocument } from '../../_option-groups/option-groups.graphql.js';
import { addOptionGroupToProductDocument, createProductOptionGroupDocument } from '../products.graphql.js';

import { OptionGroup, optionGroupSchema, SingleOptionGroupEditor } from './option-groups-editor.js';

const productOwnerDocument = graphql(`
    query ProductOwnerForOptionGroup($id: ID!) {
        product(id: $id) {
            id
            owner {
                kind
                storeId
                sellerId
            }
        }
    }
`);

/**
 * The owner of a new option group: the Product's, because a Product uses global option groups or
 * those of its own owner. Without it the server gives the active Store, which a global Product
 * can't use.
 */
function toOptionGroupOwner(
    owner:
        | { kind: 'GLOBAL' | 'STORE' | 'SELLER'; storeId?: string | null; sellerId?: string | null }
        | null
        | undefined,
) {
    if (!owner) {
        return undefined;
    }
    return {
        kind: owner.kind,
        ...(owner.kind === 'STORE' && owner.storeId ? { storeId: owner.storeId } : {}),
        ...(owner.kind === 'SELLER' && owner.sellerId ? { sellerId: owner.sellerId } : {}),
    };
}

export function AddOptionGroupDialog({
    productId,
    existingGroupIds,
    onSuccess,
    trigger,
}: Readonly<{
    productId: string;
    existingGroupIds?: string[];
    onSuccess?: () => void;
    trigger?: React.ReactElement;
}>) {
    const [open, setOpen] = useState(false);
    const [activeTab, setActiveTab] = useState<string>('existing');
    const { t } = useLingui();
    const defaultLanguageCode = useDefaultLanguageCode();
    // The page's scope, such as the Store of the product page's link
    const scopedApi = useScopedApi();
    const localQueryKey = useLocalScope()?.queryKey;

    const form = useForm<OptionGroup>({
        resolver: zodResolver(optionGroupSchema),
        defaultValues: {
            name: '',
            values: [],
        },
        mode: 'onChange',
    });

    // The option group is created with the Product's owner, so it can't be created before that is
    // loaded, nor when it could not be
    const {
        data: productOwnerData,
        error: ownerError,
        refetch: refetchOwner,
    } = useQuery({
        queryKey: ['productOwnerForOptionGroup', productId, localQueryKey],
        queryFn: () => scopedApi.query(productOwnerDocument, { id: productId }),
        enabled: open,
    });

    const createOptionGroupMutation = useMutation({
        mutationFn: scopedApi.mutate(createProductOptionGroupDocument),
    });

    const addOptionGroupToProductMutation = useMutation({
        mutationFn: scopedApi.mutate(addOptionGroupToProductDocument),
    });

    const handleAssignExisting = async (optionGroupId: string) => {
        if (addOptionGroupToProductMutation.isPending) return;
        try {
            await addOptionGroupToProductMutation.mutateAsync({
                productId,
                optionGroupId,
            });
            toast.success(t`Successfully assigned option group`);
            setOpen(false);
            onSuccess?.();
        } catch (error) {
            toast.error(t`Failed to assign option group`, {
                description: error instanceof Error ? error.message : t`Unknown error`,
            });
        }
    };

    const handleCreateNew = form.handleSubmit(async formValue => {
        try {
            const createResult = await createOptionGroupMutation.mutateAsync({
                input: {
                    owner: toOptionGroupOwner(productOwnerData?.product?.owner),
                    code: formValue.name.toLowerCase().replace(/\s+/g, '-'),
                    translations: [
                        {
                            languageCode: defaultLanguageCode,
                            name: formValue.name,
                        },
                    ],
                    options: formValue.values.map(value => ({
                        code: value.value.toLowerCase().replace(/\s+/g, '-'),
                        translations: [
                            {
                                languageCode: defaultLanguageCode,
                                name: value.value,
                            },
                        ],
                    })),
                },
            });

            if (createResult?.createProductOptionGroup) {
                await addOptionGroupToProductMutation.mutateAsync({
                    productId,
                    optionGroupId: createResult.createProductOptionGroup.id,
                });
            }

            toast.success(t`Successfully created option group`);
            setOpen(false);
            onSuccess?.();
        } catch (error) {
            toast.error(t`Failed to create option group`, {
                description: error instanceof Error ? error.message : t`Unknown error`,
            });
        }
    });

    return (
        <Dialog
            open={open}
            onOpenChange={isOpen => {
                setOpen(isOpen);
                if (!isOpen) {
                    form.reset();
                    setActiveTab('existing');
                }
            }}
        >
            {trigger ? (
                <DialogTrigger render={trigger} />
            ) : (
                <DialogTrigger
                    render={<Button variant="outline" size="sm" type="button" className="w-full gap-2" />}
                >
                    <Plus className="h-4 w-4" />
                    <Trans>Add option group</Trans>
                </DialogTrigger>
            )}
            <DialogContent showCloseButton size="lg">
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Add option group to product</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>Assign an existing option group or create a new one</Trans>
                    </DialogDescription>
                </DialogHeader>
                <Tabs value={activeTab} onValueChange={setActiveTab}>
                    <TabsList className="grid w-full grid-cols-2">
                        <TabsTrigger value="existing">
                            <Link className="mr-2 h-4 w-4" />
                            <Trans>Assign existing</Trans>
                        </TabsTrigger>
                        <TabsTrigger value="new">
                            <Plus className="mr-2 h-4 w-4" />
                            <Trans>Create new</Trans>
                        </TabsTrigger>
                    </TabsList>
                    <TabsContent value="existing">
                        <OptionGroupSearch
                            existingGroupIds={existingGroupIds}
                            onSelect={handleAssignExisting}
                            isPending={addOptionGroupToProductMutation.isPending}
                        />
                    </TabsContent>
                    <TabsContent value="new">
                        <div className="space-y-4">
                            <Form {...form}>
                                <SingleOptionGroupEditor control={form.control} fieldArrayPath={''} />
                            </Form>
                            {ownerError && (
                                <ErrorState
                                    size="sm"
                                    description={ownerError.message}
                                    onRetry={() => void refetchOwner()}
                                    retryLabel={t`Try again`}
                                />
                            )}
                        </div>
                        <DialogFooter className="mt-4">
                            <Button
                                onClick={handleCreateNew}
                                disabled={
                                    !form.formState.isValid ||
                                    !productOwnerData?.product ||
                                    createOptionGroupMutation.isPending ||
                                    addOptionGroupToProductMutation.isPending
                                }
                            >
                                <Save className="mr-2 h-4 w-4" />
                                <Trans>Save option group</Trans>
                            </Button>
                        </DialogFooter>
                    </TabsContent>
                </Tabs>
            </DialogContent>
        </Dialog>
    );
}

function OptionGroupSearch({
    existingGroupIds = [],
    onSelect,
    isPending,
}: Readonly<{
    existingGroupIds?: string[];
    onSelect: (optionGroupId: string) => void;
    isPending: boolean;
}>) {
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedSearchTerm = useDebounce(searchTerm, 300);
    const { t } = useLingui();
    const scopedApi = useScopedApi();
    const localQueryKey = useLocalScope()?.queryKey;

    const { data, isLoading } = useQuery({
        queryKey: ['option-groups-search', debouncedSearchTerm, localQueryKey],
        queryFn: () =>
            scopedApi.query(optionGroupListDocument, {
                options: {
                    take: 20,
                    sort: { name: 'ASC' },
                    filter: debouncedSearchTerm ? { name: { contains: debouncedSearchTerm } } : undefined,
                },
            }),
    });

    const items = data?.productOptionGroups?.items ?? [];
    const sortedItems = [...items].sort((a, b) => {
        const aAssigned = existingGroupIds.includes(a.id);
        const bAssigned = existingGroupIds.includes(b.id);
        if (aAssigned !== bAssigned) return aAssigned ? -1 : 1;
        return 0;
    });

    return (
        <Command shouldFilter={false} className="border rounded-md">
            <CommandInput
                placeholder={t`Search option groups...`}
                onValueChange={setSearchTerm}
                className="h-10"
            />
            <CommandList className="max-h-[300px]">
                <CommandEmpty>
                    {isLoading ? (
                        <LoadingState variant="spinner" className="py-4" />
                    ) : (
                        <Trans>No option groups found</Trans>
                    )}
                </CommandEmpty>
                {sortedItems.map(group => {
                    const isAlreadyAssigned = existingGroupIds.includes(group.id);
                    return (
                        <CommandItem
                            key={group.id}
                            disabled={isAlreadyAssigned || isPending}
                            onSelect={() => {
                                if (!isAlreadyAssigned) {
                                    onSelect(group.id);
                                }
                            }}
                            className="flex items-center justify-between"
                        >
                            <div>
                                <div className="font-medium">{group.name}</div>
                                <div className="text-sm text-muted-foreground">{group.code}</div>
                            </div>
                            {isAlreadyAssigned && (
                                <Badge variant="default" className="ml-2">
                                    <Check className="mr-1 h-3 w-3" />
                                    <Trans>Assigned</Trans>
                                </Badge>
                            )}
                        </CommandItem>
                    );
                })}
            </CommandList>
        </Command>
    );
}
