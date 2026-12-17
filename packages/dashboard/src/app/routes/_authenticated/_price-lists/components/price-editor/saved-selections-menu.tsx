import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from '@/vdb/components/ui/field.js';
import { Input } from '@/vdb/components/ui/input.js';
import { RadioGroup, RadioGroupItem } from '@/vdb/components/ui/radio-group.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { useSavedViews } from '@/vdb/hooks/use-saved-views.js';
import type { SavedView } from '@/vdb/types/saved-views.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Bookmark } from 'lucide-react';
import { useState } from 'react';

import { selectionFilters, selectionSearch } from '../../utils/price-editor-filters.js';
import type { PriceEditorSearch } from '../../utils/price-editor-search.js';

/** Saving or deleting a selection shows one toast, which the next one replaces. */
const TOAST_ID = 'price-editor-selection';

/** A saved view holds no table columns here: the price lists in the columns are part of its filters. */
const NO_COLUMN_CONFIG = { columnOrder: [], columnVisibility: {} };

type Scope = SavedView['scope'];

/**
 * Saved selections: views of the editor kept by name. Each holds the source of the rows, the
 * price lists in the columns, the filter, the search and the tier view, never prices or drafts.
 * They are saved views of the settings store: an administrator's own, or global ones that every
 * administrator sees, which a role that manages global views can save and delete.
 */
export function SavedSelectionsMenu({
    search,
    onOpen,
}: Readonly<{
    /** The current view, with the price lists in the columns. */
    search: PriceEditorSearch;
    onOpen: (search: PriceEditorSearch) => void;
}>) {
    const { savedViewsAreAvailable, userViews, globalViews, canManageGlobalViews, deleteView } =
        useSavedViews();
    const [saving, setSaving] = useState(false);
    const { t } = useLingui();
    if (!savedViewsAreAvailable) {
        return null;
    }
    const deletable = [...userViews, ...(canManageGlobalViews ? globalViews : [])];
    const remove = async (view: SavedView) => {
        const name = view.name;
        try {
            await deleteView(view.id);
            toast.success(t`Deleted ${name}`, { id: TOAST_ID });
        } catch {
            toast.error(t`Could not delete ${name}`, { id: TOAST_ID });
        }
    };
    // A saved view is stored data: it goes through the same check as a typed URL.
    const item = (view: SavedView) => (
        <DropdownMenuItem key={view.id} onClick={() => onOpen(selectionSearch(view.filters))}>
            {view.name}
        </DropdownMenuItem>
    );

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" />}>
                    <Bookmark />
                    <Trans>Saved selections</Trans>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-56">
                    {userViews.length > 0 && <DropdownMenuGroup>{userViews.map(item)}</DropdownMenuGroup>}
                    {globalViews.length > 0 && (
                        <DropdownMenuGroup>
                            <DropdownMenuLabel>
                                <Trans>Global</Trans>
                            </DropdownMenuLabel>
                            {globalViews.map(item)}
                        </DropdownMenuGroup>
                    )}
                    {(userViews.length > 0 || globalViews.length > 0) && <DropdownMenuSeparator />}
                    <DropdownMenuItem onClick={() => setSaving(true)}>
                        <Trans>Save selection</Trans>
                    </DropdownMenuItem>
                    {deletable.length > 0 && (
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>
                                <Trans>Delete</Trans>
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent>
                                {deletable.map(view => (
                                    <DropdownMenuItem
                                        key={view.id}
                                        variant="destructive"
                                        onClick={() => void remove(view)}
                                    >
                                        {view.name}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
            <Dialog open={saving} onOpenChange={setSaving}>
                <DialogContent data-testid="save-selection-dialog">
                    {saving && <SaveSelectionForm search={search} onSaved={() => setSaving(false)} />}
                </DialogContent>
            </Dialog>
        </>
    );
}

/** The dialog's content. It mounts with the dialog, so each opening starts empty. */
function SaveSelectionForm({
    search,
    onSaved,
}: Readonly<{ search: PriceEditorSearch; onSaved: () => void }>) {
    const { saveView, userViews, globalViews, canManageGlobalViews } = useSavedViews();
    const [value, setValue] = useState('');
    const [scope, setScope] = useState<Scope>('user');
    const [pending, setPending] = useState(false);
    const { t } = useLingui();
    const name = value.trim();
    const taken = (scope === 'user' ? userViews : globalViews).some(view => view.name === name);

    const save = async () => {
        if (!name || taken || pending) {
            return;
        }
        setPending(true);
        try {
            await saveView({
                name,
                scope,
                filters: selectionFilters(search),
                columnConfig: NO_COLUMN_CONFIG,
            });
            toast.success(t`Saved ${name}`, { id: TOAST_ID });
            onSaved();
        } catch {
            toast.error(t`Could not save the selection`, { id: TOAST_ID });
            setPending(false);
        }
    };

    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    <Trans>Save selection</Trans>
                </DialogTitle>
                <DialogDescription>
                    <Trans>
                        Keeps the rows, the price lists, the filter and the search. Prices are not saved.
                    </Trans>
                </DialogDescription>
            </DialogHeader>
            <form
                id="save-selection-form"
                className="flex flex-col gap-4"
                onSubmit={event => {
                    event.preventDefault();
                    void save();
                }}
            >
                <Field data-invalid={taken || undefined}>
                    <FieldLabel htmlFor="save-selection-name">
                        <Trans>Name</Trans>
                    </FieldLabel>
                    <Input
                        id="save-selection-name"
                        autoFocus
                        maxLength={100}
                        value={value}
                        aria-invalid={taken || undefined}
                        onChange={event => setValue(event.target.value)}
                    />
                    {taken && (
                        <FieldError>
                            <Trans>A selection with this name exists. Choose another name.</Trans>
                        </FieldError>
                    )}
                </Field>
                {canManageGlobalViews && (
                    <FieldSet>
                        <FieldLegend variant="label">
                            <Trans>Visible to</Trans>
                        </FieldLegend>
                        <RadioGroup value={scope} onValueChange={next => setScope(next as Scope)}>
                            <Field orientation="horizontal" className="gap-2">
                                <RadioGroupItem value="user" id="save-selection-user" />
                                <FieldLabel htmlFor="save-selection-user" className="font-normal">
                                    <Trans>Only you</Trans>
                                </FieldLabel>
                            </Field>
                            <Field orientation="horizontal" className="gap-2">
                                <RadioGroupItem value="global" id="save-selection-global" />
                                <FieldLabel htmlFor="save-selection-global" className="font-normal">
                                    <Trans>Every administrator</Trans>
                                </FieldLabel>
                            </Field>
                        </RadioGroup>
                    </FieldSet>
                )}
            </form>
            <DialogFooter>
                <DialogClose render={<Button type="button" variant="outline" />}>
                    <Trans>Cancel</Trans>
                </DialogClose>
                <Button type="submit" form="save-selection-form" disabled={!name || taken || pending}>
                    <Trans>Save selection</Trans>
                </Button>
            </DialogFooter>
        </>
    );
}
