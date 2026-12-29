import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Input } from '@/vdb/components/ui/input.js';
import { api } from '@/vdb/graphql/api.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { deleteTagDocument, updateTagDocument } from '../assets.graphql.js';
import { useTagSearch } from '../hooks/use-tag-search.js';

interface Tag {
    id: string;
    value: string;
}

interface ManageTagsDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onTagsUpdated?: () => void;
}

export function ManageTagsDialog({ open, onOpenChange, onTagsUpdated }: Readonly<ManageTagsDialogProps>) {
    const queryClient = useQueryClient();
    const [toDelete, setToDelete] = useState<string[]>([]);
    const [toUpdate, setToUpdate] = useState<Tag[]>([]);
    const [isSaving, setIsSaving] = useState(false);

    // Update tag mutation
    const updateTagMutation = useMutation({
        mutationFn: ({ id, value }: { id: string; value: string }) =>
            api.mutate(updateTagDocument, { input: { id, value } }),
    });

    // Delete tag mutation
    const deleteTagMutation = useMutation({
        mutationFn: (id: string) => api.mutate(deleteTagDocument, { id }),
    });

    const toggleDelete = (id: string) => {
        if (toDelete.includes(id)) {
            setToDelete(toDelete.filter(_id => _id !== id));
        } else {
            setToDelete([...toDelete, id]);
        }
    };

    const updateTagValue = (tag: Tag, value: string) => {
        const others = toUpdate.filter(item => item.id !== tag.id);
        // A value that is back to the original is no longer an update
        setToUpdate(value === tag.value ? others : [...others, { id: tag.id, value }]);
    };

    const hasChanges = toDelete.length > 0 || toUpdate.length > 0;

    const handleCancel = () => {
        setToDelete([]);
        setToUpdate([]);
        onOpenChange(false);
    };

    const handleSave = async () => {
        setIsSaving(true);

        try {
            const operations = [];

            // Delete operations
            for (const id of toDelete) {
                operations.push(deleteTagMutation.mutateAsync(id));
            }

            // Update operations (skip if marked for deletion)
            for (const item of toUpdate) {
                if (!toDelete.includes(item.id)) {
                    operations.push(updateTagMutation.mutateAsync(item));
                }
            }

            await Promise.all(operations);

            // Invalidate tags query to refresh the list
            await queryClient.invalidateQueries({ queryKey: ['tags'] });

            // Also invalidate asset queries to refresh any assets using these tags
            await queryClient.invalidateQueries({ queryKey: ['asset'] });

            toast.success('Tags updated successfully');

            // Call callback to notify parent component
            if (onTagsUpdated) {
                onTagsUpdated();
            }

            // Reset state
            setToDelete([]);
            setToUpdate([]);
            onOpenChange(false);
        } catch (error) {
            toast.error('Failed to update tags', {
                description: error instanceof Error ? error.message : 'Unknown error',
            });
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Manage Tags</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            Edit or delete tags. When you save, deleted tags are removed from every asset.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>

                <ManageTagsList
                    toDelete={toDelete}
                    toUpdate={toUpdate}
                    disabled={isSaving}
                    onToggleDelete={toggleDelete}
                    onValueChange={updateTagValue}
                />

                <DialogFooter>
                    <Button variant="outline" onClick={handleCancel} disabled={isSaving}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button onClick={handleSave} disabled={!hasChanges || isSaving}>
                        {isSaving ? <Trans>Saving...</Trans> : <Trans>Save Changes</Trans>}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The tags that match the search. It mounts with the dialog's content, so each opening starts with an
 * empty search. The changes are kept by the dialog, also those of tags that a new search hides.
 */
function ManageTagsList({
    toDelete,
    toUpdate,
    disabled,
    onToggleDelete,
    onValueChange,
}: Readonly<{
    toDelete: string[];
    toUpdate: Tag[];
    disabled: boolean;
    onToggleDelete: (id: string) => void;
    onValueChange: (tag: Tag, value: string) => void;
}>) {
    const { t } = useLingui();
    const [searchValue, setSearchValue] = useState('');
    const { tags, isLoading, fetchNextPage, hasNextPage } = useTagSearch(searchValue);

    return (
        <div className="space-y-2">
            <Input
                value={searchValue}
                onChange={e => setSearchValue(e.target.value)}
                aria-label={t`Search tags...`}
                placeholder={t`Search tags...`}
            />
            {/* A fixed height, so the dialog does not change size with the number of matches */}
            <div className="h-[min(25rem,50dvh)] overflow-y-auto space-y-2" aria-busy={isLoading}>
                {tags.length === 0 && (
                    <div className="p-2 text-sm text-muted-foreground">
                        {isLoading ? <Trans>Loading tags...</Trans> : <Trans>No tags found</Trans>}
                    </div>
                )}
                {tags.map(tag => {
                    const isDeleted = toDelete.includes(tag.id);
                    const update = toUpdate.find(item => item.id === tag.id);

                    return (
                        <div
                            key={tag.id}
                            className={cn(
                                'flex items-center gap-2 p-2 rounded-md',
                                isDeleted && 'opacity-50',
                            )}
                        >
                            <Input
                                value={update?.value ?? tag.value}
                                onChange={e => onValueChange(tag, e.target.value)}
                                disabled={isDeleted || disabled}
                                className={cn('flex-1', update && !isDeleted && 'border-primary')}
                            />
                            <Button
                                variant={isDeleted ? 'destructive' : 'ghost'}
                                size="icon"
                                onClick={() => onToggleDelete(tag.id)}
                                disabled={disabled}
                                aria-label={isDeleted ? t`Restore ${tag.value}` : t`Delete ${tag.value}`}
                                aria-pressed={isDeleted}
                            >
                                <Trash2 />
                            </Button>
                        </div>
                    );
                })}
                {hasNextPage && (
                    <Button
                        variant="ghost"
                        size="sm"
                        className="w-full"
                        onClick={() => !isLoading && fetchNextPage()}
                    >
                        <Trans>Load more</Trans>
                    </Button>
                )}
            </div>
        </div>
    );
}
