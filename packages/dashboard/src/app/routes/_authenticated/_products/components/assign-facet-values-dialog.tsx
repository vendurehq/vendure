import { FacetValueChip } from '@/vdb/components/shared/facet-value-chip.js';
import { FacetValue, FacetValueSelector } from '@/vdb/components/shared/facet-value-selector.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { LoadingState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { getDetailQueryOptions } from '@/vdb/framework/page/use-detail-page.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';

interface EntityWithFacetValues {
    id: string;
    name: string;
    sku?: string;
    facetValues: Array<{
        id: string;
        name: string;
        code: string;
        facet: {
            id: string;
            name: string;
            code: string;
        };
    }>;
}

interface AssignFacetValuesDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    entityIds: string[];
    entityType: 'products' | 'variants';
    queryFn: (variables: any) => Promise<ResultOf<any>>;
    mutationFn: (variables: any) => Promise<ResultOf<any>>;
    detailDocument: any;
    onSuccess?: () => void;
}

export function AssignFacetValuesDialog({
    open,
    onOpenChange,
    entityIds,
    entityType,
    queryFn,
    mutationFn,
    detailDocument,
    onSuccess,
}: AssignFacetValuesDialogProps) {
    const { t } = useLingui();
    const [selectedValues, setSelectedValues] = useState<FacetValue[]>([]);
    const [facetValuesRemoved, setFacetValuesRemoved] = useState(false);
    const [removedFacetValues, setRemovedFacetValues] = useState<Set<string>>(new Set());
    const queryClient = useQueryClient();
    const entityIdsLength = entityIds.length;
    // The entities of the page's scope have their own cache entry
    const localQueryKey = useLocalScope()?.queryKey;

    // Fetch existing facet values for the entities
    const { data: entitiesData, isLoading } = useQuery({
        queryKey: [`${entityType}WithFacetValues`, entityIds, localQueryKey],
        queryFn: () => queryFn({ ids: entityIds }),
        enabled: open && entityIds.length > 0,
    });

    const { mutate, isPending } = useMutation({
        mutationFn,
        onSuccess: () => {
            toast.success(
                entityType === 'products'
                    ? plural(entityIdsLength, {
                          one: 'Successfully updated facet values for # product',
                          other: 'Successfully updated facet values for # products',
                      })
                    : plural(entityIdsLength, {
                          one: 'Successfully updated facet values for # variant',
                          other: 'Successfully updated facet values for # variants',
                      }),
            );
            onSuccess?.();
            onOpenChange(false);
            // Reset state
            setSelectedValues([]);
            setFacetValuesRemoved(false);
            setRemovedFacetValues(new Set());
            entityIds.forEach(id => {
                const { queryKey } = getDetailQueryOptions(detailDocument, { id });
                queryClient.removeQueries({ queryKey });
            });
        },
        onError: () => {
            toast.error(
                entityType === 'products'
                    ? plural(entityIdsLength, {
                          one: 'Failed to update facet values for # product',
                          other: 'Failed to update facet values for # products',
                      })
                    : plural(entityIdsLength, {
                          one: 'Failed to update facet values for # variant',
                          other: 'Failed to update facet values for # variants',
                      }),
            );
        },
    });

    const handleAssign = () => {
        if (selectedValues.length === 0 && !facetValuesRemoved) {
            toast.error(t`Please select at least one facet value or make changes to existing ones`);
            return;
        }

        const items =
            entityType === 'products'
                ? (entitiesData as any)?.products?.items
                : (entitiesData as any)?.productVariants?.items;

        if (!items) {
            return;
        }

        const selectedFacetValueIds = selectedValues.map(sv => sv.id);

        mutate({
            input: items.map((entity: EntityWithFacetValues) => ({
                id: entity.id,
                facetValueIds: [
                    ...new Set([
                        ...entity.facetValues
                            .filter((fv: any) => !removedFacetValues.has(fv.id))
                            .map((fv: any) => fv.id),
                        ...selectedFacetValueIds,
                    ]),
                ],
            })),
        });
    };

    const handleFacetValueSelect = (facetValue: FacetValue) => {
        setSelectedValues(prev => [...prev, facetValue]);
    };

    const removeFacetValue = (entityId: string, facetValueId: string) => {
        setRemovedFacetValues(prev => new Set([...prev, facetValueId]));
        setFacetValuesRemoved(true);
    };

    const handleCancel = () => {
        onOpenChange(false);
        // Reset state
        setSelectedValues([]);
        setFacetValuesRemoved(false);
        setRemovedFacetValues(new Set());
    };

    // Filter out removed facet values for display
    const getDisplayFacetValues = (entity: EntityWithFacetValues) => {
        return entity.facetValues.filter(fv => !removedFacetValues.has(fv.id));
    };

    const items =
        entityType === 'products'
            ? (entitiesData as any)?.products?.items
            : (entitiesData as any)?.productVariants?.items;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                size="xl"
                className="max-h-[80vh] overflow-hidden flex flex-col"
                onKeyDown={event => event.stopPropagation()}
            >
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Edit facet values</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        {entityType === 'products' ? (
                            <Plural
                                value={entityIdsLength}
                                one="Add or remove facet values for # product"
                                other="Add or remove facet values for # products"
                            />
                        ) : (
                            <Plural
                                value={entityIdsLength}
                                one="Add or remove facet values for # variant"
                                other="Add or remove facet values for # variants"
                            />
                        )}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex-1 overflow-hidden flex flex-col gap-4">
                    {/* Add new facet values section */}
                    <div className="flex items-center gap-2">
                        <div className="text-sm font-medium">
                            <Trans>Add facet value</Trans>
                        </div>
                        <FacetValueSelector onValueSelect={handleFacetValueSelect} />
                    </div>

                    {/* Entities table */}
                    <div className="flex-1 overflow-auto">
                        {isLoading ? (
                            <LoadingState variant="spinner" className="py-8" />
                        ) : items ? (
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>
                                            {entityType === 'products' ? (
                                                <Trans>Product</Trans>
                                            ) : (
                                                <Trans>Variant</Trans>
                                            )}
                                        </TableHead>
                                        {entityType === 'variants' && (
                                            <TableHead>
                                                <Trans>SKU</Trans>
                                            </TableHead>
                                        )}
                                        <TableHead>
                                            <Trans>Current facet values</Trans>
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {items.map((entity: EntityWithFacetValues) => {
                                        const displayFacetValues = getDisplayFacetValues(entity);
                                        return (
                                            <TableRow key={entity.id}>
                                                <TableCell className="align-top whitespace-normal">
                                                    <div className="font-medium">{entity.name}</div>
                                                </TableCell>
                                                {entityType === 'variants' && (
                                                    <TableCell className="align-top">
                                                        <div className="text-sm text-muted-foreground">
                                                            {entity.sku}
                                                        </div>
                                                    </TableCell>
                                                )}
                                                <TableCell className="whitespace-normal">
                                                    <div className="flex flex-wrap gap-2">
                                                        {displayFacetValues.map(facetValue => (
                                                            <FacetValueChip
                                                                key={facetValue.id}
                                                                facetValue={facetValue}
                                                                removable={true}
                                                                onRemove={() =>
                                                                    removeFacetValue(entity.id, facetValue.id)
                                                                }
                                                            />
                                                        ))}
                                                        {displayFacetValues.length === 0 && (
                                                            <div className="text-sm text-muted-foreground">
                                                                <Trans>No facet values</Trans>
                                                            </div>
                                                        )}
                                                    </div>
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        ) : null}
                    </div>

                    {/* Selected values summary */}
                    {selectedValues.length > 0 && (
                        <div className="border-t pt-4">
                            <div className="text-sm font-medium mb-2">
                                <Trans>New facet values to add:</Trans>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {selectedValues.map(facetValue => (
                                    <FacetValueChip
                                        key={facetValue.id}
                                        facetValue={facetValue}
                                        removable={false}
                                    />
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={handleCancel}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button
                        onClick={handleAssign}
                        disabled={(selectedValues.length === 0 && !facetValuesRemoved) || isPending}
                    >
                        <Trans>Update</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
