import { Button } from '@/vdb/components/ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { AssetFragment } from '@/vdb/graphql/fragments.js';
import { cn } from '@/vdb/lib/utils.js';
import {
    closestCenter,
    DndContext,
    DragEndEvent,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
} from '@dnd-kit/core';
import {
    arrayMove,
    horizontalListSortingStrategy,
    rectSortingStrategy,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Trans, useLingui } from '@lingui/react/macro';
import { EllipsisIcon, ImageIcon, PaperclipIcon, PlusIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode, useCallback, useEffect, useState } from 'react';

import { AssetPickerDialog } from './asset/asset-picker-dialog.js';
import { AssetPreviewDialog } from './asset/asset-preview-dialog.js';
import { VendureImage } from './vendure-image.js';

type Asset = AssetFragment;

export interface EntityAssetValue {
    assetIds?: string[] | null;
    featuredAssetId?: string | null;
}

interface EntityAssetsProps {
    assets?: Asset[];
    featuredAsset?: Asset | null;
    compact?: boolean;
    updatePermissions?: boolean;
    multiSelect?: boolean;
    value?: EntityAssetValue;
    onBlur?: () => void;
    onChange?: (change: EntityAssetValue) => void;
}

// The featured image, as a button that opens its preview
function FeaturedImageButton({
    asset,
    className,
    imageClassName,
    ...props
}: Omit<ComponentProps<typeof Button>, 'className'> & {
    asset: Asset;
    className: string;
    imageClassName: string;
}) {
    const { t } = useLingui();
    return (
        <Button
            variant="link"
            // eslint-disable-next-line vendure/button-repaint-syntax -- OSS-1775: the design system has no pressable image tile
            className={cn('p-0 active:scale-none', className)}
            aria-label={t`Preview of ${asset.name}`}
            {...props}
        >
            <VendureImage asset={asset} mode="crop" preset="small" className={imageClassName} />
        </Button>
    );
}

// FeaturedAsset component
interface FeaturedAssetProps {
    featuredAsset?: Asset | null;
    compact?: boolean;
    updatePermissions: boolean;
    onSelectAssets: () => void;
    onPreviewAsset: (asset: Asset) => void;
}

function FeaturedAsset({
    featuredAsset,
    compact = false,
    updatePermissions,
    onSelectAssets,
    onPreviewAsset,
}: FeaturedAssetProps) {
    const { t } = useLingui();
    const placeholder = updatePermissions ? (
        <Button variant="ghost" size="icon-lg" aria-label={t`Add asset`} onClick={onSelectAssets}>
            <ImageIcon className="size-10 text-muted-foreground" />
        </Button>
    ) : (
        <div className="flex flex-col items-center justify-center text-muted-foreground">
            <ImageIcon className={compact ? 'h-10 w-10' : 'h-16 w-16'} />
            {!compact && (
                <div className="mt-2">
                    <Trans>No featured asset</Trans>
                </div>
            )}
        </div>
    );
    return (
        <div
            data-testid="entity-assets-featured"
            className={`flex items-center justify-center ${compact ? 'h-40' : 'h-64'} border border-dashed rounded-md`}
        >
            {featuredAsset ? (
                <FeaturedImageButton
                    asset={featuredAsset}
                    onClick={() => onPreviewAsset(featuredAsset)}
                    className="h-full max-w-full rounded-sm border-0"
                    imageClassName="max-w-full max-h-full object-contain"
                />
            ) : (
                placeholder
            )}
        </div>
    );
}

// Sortable asset item component
function SortableAsset({
    asset,
    compact,
    isFeatured,
    updatePermissions,
    onPreview,
    onSetAsFeatured,
    onRemove,
}: {
    asset: Asset;
    compact: boolean;
    isFeatured: boolean;
    updatePermissions: boolean;
    onPreview: (asset: Asset) => void;
    onSetAsFeatured: (asset: Asset) => void;
    onRemove: (asset: Asset) => void;
}) {
    const { t } = useLingui();
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: asset.id,
        disabled: !updatePermissions,
    });
    // True until the menu has closed, so the trigger stays visible until focus returns to it.
    const [isMenuVisible, setIsMenuVisible] = useState(false);

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    };

    return (
        // Above the next thumbnail, which would cover part of the focus ring of the menu trigger.
        <div ref={setNodeRef} style={style} className="relative group has-focus-visible:z-1">
            {/* Draggable Image Area. The attributes make it the tab stop, so they stay with the
                listeners: a key press does not reach the listeners from a parent element. */}
            <div
                {...attributes}
                {...listeners}
                aria-label={t`Reorder ${asset.name}`}
                className={`
                    flex items-center justify-center
                    ${compact ? 'w-12 h-12' : 'w-16 h-16'}
                    border rounded-md overflow-hidden cursor-grab bg-muted
                    ${isFeatured ? 'border-primary ring-1 ring-primary/30' : 'border-border'}
                    ${updatePermissions ? 'hover:border-muted-foreground' : ''}
                    ${isDragging ? 'opacity-50 cursor-grabbing' : ''}
                `}
            >
                {/* A fixed size: an image that fails to load would otherwise grow to fit its alt text. */}
                <VendureImage
                    asset={asset}
                    mode="crop"
                    preset="tiny"
                    className={compact ? undefined : 'size-full object-cover'}
                />
            </div>

            {/* Menu Trigger. It lies on a photo, so it takes the variant with an opaque fill. */}
            {updatePermissions && (
                <div
                    className={cn(
                        'absolute -top-2 -right-2 opacity-0 group-hover:opacity-100 has-focus-visible:opacity-100 transition-opacity has-focus-visible:transition-none',
                        isMenuVisible && 'opacity-100',
                    )}
                >
                    <DropdownMenu
                        onOpenChange={open => open && setIsMenuVisible(true)}
                        onOpenChangeComplete={open => !open && setIsMenuVisible(false)}
                    >
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    variant="outline"
                                    size="icon-xs"
                                    data-hit-area="visual"
                                    // The focus ring sits inside the button, as in Tabs, on its
                                    // opaque fill. So the photo below cannot lower its contrast.
                                    className="rounded-full focus-visible:-outline-offset-2"
                                    aria-label={t`Actions for ${asset.name}`}
                                />
                            }
                        >
                            <EllipsisIcon className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <DropdownMenuItem onClick={() => onPreview(asset)}>
                                <Trans>Preview</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={isFeatured} onClick={() => onSetAsFeatured(asset)}>
                                Set as featured asset
                            </DropdownMenuItem>
                            <DropdownMenuItem className="text-destructive" onClick={() => onRemove(asset)}>
                                Remove asset
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}
        </div>
    );
}

export function EntityAssets({
    assets: initialAssets = [],
    featuredAsset: initialFeaturedAsset,
    compact = false,
    updatePermissions = true,
    multiSelect = true,
    onChange,
}: EntityAssetsProps) {
    const [assets, setAssets] = useState<Asset[]>([...initialAssets]);
    const [featuredAsset, setFeaturedAsset] = useState<Asset | undefined | null>(initialFeaturedAsset);
    const [isPickerOpen, setIsPickerOpen] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [addAssetElement, setAddAssetElement] = useState<HTMLButtonElement | null>(null);
    const [shouldFocusAddAsset, setShouldFocusAddAsset] = useState(false);

    // A field that becomes read-only closes the picker, and it stays closed when editing is allowed again.
    if (isPickerOpen && !updatePermissions) {
        setIsPickerOpen(false);
    }

    // A pick replaces the compact empty slot with the image, so the picker cannot return focus to it.
    useEffect(() => {
        if (shouldFocusAddAsset) {
            setShouldFocusAddAsset(false);
            if (document.activeElement === document.body) {
                addAssetElement?.focus();
            }
        }
    }, [shouldFocusAddAsset, addAssetElement]);

    // Setup sensors for drag and drop
    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    );

    // Update internal state when props change
    useEffect(() => {
        if (initialAssets.length) {
            setAssets([...initialAssets]);
        }
    }, [initialAssets]);

    useEffect(() => {
        setFeaturedAsset(initialFeaturedAsset);
    }, [initialFeaturedAsset]);

    const emitChange = useCallback(
        (newAssets: Asset[], newFeaturedAsset: Asset | undefined | null) => {
            onChange?.({
                assetIds: newAssets.map(a => a.id),
                featuredAssetId: newFeaturedAsset?.id ?? undefined,
            });
        },
        [onChange],
    );

    const handleSelectAssets = useCallback(() => {
        setIsPickerOpen(true);
    }, []);

    const handleAssetsPicked = useCallback(
        (selectedAssets: Asset[]) => {
            if (selectedAssets.length) {
                // Remove duplicates
                const uniqueAssets = multiSelect
                    ? [...new Map([...assets, ...selectedAssets].map(item => [item.id, item])).values()]
                    : selectedAssets;

                const newFeaturedAsset = !featuredAsset || !multiSelect ? selectedAssets[0] : featuredAsset;

                setAssets(uniqueAssets);
                setFeaturedAsset(newFeaturedAsset);
                setShouldFocusAddAsset(compact && !featuredAsset);
                emitChange(uniqueAssets, newFeaturedAsset);
            }
            setIsPickerOpen(false);
        },
        [assets, compact, featuredAsset, multiSelect, emitChange],
    );

    const handleSetAsFeatured = useCallback(
        (asset: Asset) => {
            setFeaturedAsset(asset);
            emitChange(assets, asset);
        },
        [assets, emitChange],
    );

    const handleRemoveAsset = useCallback(
        (asset: Asset) => {
            const newAssets = assets.filter(a => a.id !== asset.id);
            let newFeaturedAsset = featuredAsset;

            if (featuredAsset && featuredAsset.id === asset.id) {
                newFeaturedAsset = newAssets.length > 0 ? newAssets[0] : undefined;
            }

            setAssets(newAssets);
            setFeaturedAsset(newFeaturedAsset);
            emitChange(newAssets, newFeaturedAsset);
        },
        [assets, featuredAsset, emitChange],
    );

    const handleDragEnd = useCallback(
        (event: DragEndEvent) => {
            const { active, over } = event;
            const oldIndex = assets.findIndex(item => item.id === active.id);
            const newIndex = assets.findIndex(item => item.id === over?.id);

            if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
                return;
            }
            const newAssets = arrayMove(assets, oldIndex, newIndex);
            setAssets(newAssets);
            emitChange(newAssets, featuredAsset);
        },
        [assets, featuredAsset, emitChange],
    );

    const isFeatured = useCallback(
        (asset: Asset) => {
            return !!featuredAsset && featuredAsset.id === asset.id;
        },
        [featuredAsset],
    );
    // An element, not a component defined here: a new component on each render would remount the
    // button, and the asset picker could not return focus to it when it closes.
    const empty = assets.length === 0;
    // An element, not a component defined here: a new component on each render would remount the
    // button, and the asset picker could not return focus to it when it closes. For the same reason
    // the empty tile and the small tile are one button that changes size.
    const addAssetButton =
        updatePermissions &&
        (compact ? (
            <Button
                ref={setAddAssetElement}
                variant="outline"
                size="sm"
                className="w-full"
                onClick={handleSelectAssets}
            >
                <PaperclipIcon className="mr-2 h-4 w-4" />
                <Trans>Add asset</Trans>
            </Button>
        ) : (
            <Button
                variant="outline"
                // eslint-disable-next-line vendure/button-repaint-syntax -- OSS-1775: the Button sizes have no square tile size
                className={empty ? 'size-34 flex-col gap-2' : 'size-16'}
                onClick={handleSelectAssets}
            >
                <PlusIcon />
                <span className={empty ? undefined : 'sr-only'}>
                    <Trans>Add asset</Trans>
                </span>
            </Button>
        ));

    // From 6 assets the block takes the full width of the card, and the thumbnails wrap.
    // Below that, they fill two rows of three beside the featured asset.
    const many = assets.length >= 6;

    return (
        <>
            {compact ? (
                <div className="flex flex-col gap-3">
                    <FeaturedAsset
                        featuredAsset={featuredAsset}
                        compact={compact}
                        updatePermissions={updatePermissions}
                        onSelectAssets={handleSelectAssets}
                        onPreviewAsset={setPreviewAsset}
                    />
                    <AssetList
                        assets={assets}
                        compact={compact}
                        sensors={sensors}
                        updatePermissions={updatePermissions}
                        isFeatured={isFeatured}
                        onPreview={setPreviewAsset}
                        onSetAsFeatured={handleSetAsFeatured}
                        onRemove={handleRemoveAsset}
                        onDragEnd={handleDragEnd}
                    />
                    {addAssetButton}
                </div>
            ) : (
                <div data-asset-count={many ? 'many' : 'few'} className="flex items-start gap-2">
                    {featuredAsset && (
                        // Two thumbnail rows and the gap between them.
                        <FeaturedImageButton
                            data-testid="entity-assets-featured"
                            asset={featuredAsset}
                            onClick={() => setPreviewAsset(featuredAsset)}
                            className="size-34 cursor-zoom-in overflow-hidden rounded-md border-border bg-muted bg-clip-border"
                            imageClassName="size-full object-cover"
                        />
                    )}
                    <AssetList
                        assets={assets}
                        compact={compact}
                        wrap={many}
                        sensors={sensors}
                        updatePermissions={updatePermissions}
                        isFeatured={isFeatured}
                        onPreview={setPreviewAsset}
                        onSetAsFeatured={handleSetAsFeatured}
                        onRemove={handleRemoveAsset}
                        onDragEnd={handleDragEnd}
                        trailing={addAssetButton}
                    />
                    {empty && !updatePermissions && (
                        // The height of the block with assets, so the page does not move when it loads.
                        <p className="flex h-34 items-center text-muted-foreground text-sm">
                            <Trans>No assets</Trans>
                        </p>
                    )}
                </div>
            )}

            {/* Dialogs - moved outside conditional rendering */}
            {isPickerOpen && (
                <AssetPickerDialog
                    multiSelect={multiSelect}
                    onSelect={handleAssetsPicked}
                    onClose={() => setIsPickerOpen(false)}
                    open={isPickerOpen}
                />
            )}

            {previewAsset && (
                <AssetPreviewDialog
                    asset={previewAsset}
                    assets={assets}
                    onOpenChange={() => setPreviewAsset(null)}
                    open={!!previewAsset}
                    onAssetUpdated={updated => {
                        // Sync local state so a re-opened preview or cropped thumbnail
                        // reflects the new value without waiting for a parent refetch.
                        setAssets(prev =>
                            prev.map(a =>
                                a.id === updated.id ? { ...a, focalPoint: updated.focalPoint } : a,
                            ),
                        );
                        setFeaturedAsset(prev =>
                            prev && prev.id === updated.id
                                ? { ...prev, focalPoint: updated.focalPoint }
                                : prev,
                        );
                        setPreviewAsset(prev =>
                            prev && prev.id === updated.id
                                ? { ...prev, focalPoint: updated.focalPoint }
                                : prev,
                        );
                    }}
                />
            )}
        </>
    );
}

// AssetList component
interface AssetListProps {
    assets: Asset[];
    compact: boolean;
    wrap?: boolean;
    trailing?: ReactNode;
    sensors: ReturnType<typeof useSensors>;
    updatePermissions: boolean;
    isFeatured: (asset: Asset) => boolean;
    onPreview: (asset: Asset) => void;
    onSetAsFeatured: (asset: Asset) => void;
    onRemove: (asset: Asset) => void;
    onDragEnd: (event: DragEndEvent) => void;
}

function AssetList({
    assets,
    compact,
    wrap,
    trailing,
    sensors,
    updatePermissions,
    isFeatured,
    onPreview,
    onSetAsFeatured,
    onRemove,
    onDragEnd,
}: AssetListProps) {
    const items = assets.map(asset => (
        <SortableAsset
            key={asset.id}
            asset={asset}
            compact={compact}
            isFeatured={isFeatured(asset)}
            updatePermissions={updatePermissions}
            onPreview={onPreview}
            onSetAsFeatured={onSetAsFeatured}
            onRemove={onRemove}
        />
    ));
    return (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext
                items={assets.map(asset => asset.id)}
                strategy={compact ? horizontalListSortingStrategy : rectSortingStrategy}
            >
                {compact ? (
                    // The padding keeps the focus ring of the menu trigger inside the scroll area.
                    // The negative margin takes it back, so the thumbnails line up with the block.
                    <div className="-m-2 max-h-36 overflow-auto p-3">
                        <div className="flex flex-wrap gap-2">{items}</div>
                    </div>
                ) : (
                    <div
                        className={
                            wrap
                                ? 'flex min-w-0 flex-1 flex-wrap gap-2'
                                : 'grid grid-cols-[repeat(3,auto)] justify-start gap-2'
                        }
                    >
                        {items}
                        {trailing}
                    </div>
                )}
            </SortableContext>
        </DndContext>
    );
}
