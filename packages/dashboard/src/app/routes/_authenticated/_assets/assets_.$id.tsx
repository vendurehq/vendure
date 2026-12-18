import { AssetFocalPointEditor } from '@/vdb/components/shared/asset/asset-focal-point-editor.js';
import { AssetPreviewSelector } from '@/vdb/components/shared/asset/asset-preview-selector.js';
import { PreviewPreset } from '@/vdb/components/shared/asset/asset-preview.js';
import { AssetProperties } from '@/vdb/components/shared/asset/asset-properties.js';
import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { TranslatableFormFieldWrapper } from '@/vdb/components/shared/translatable-form-field.js';
import { VendureImage } from '@/vdb/components/shared/vendure-image.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    CustomFieldsPageBlock,
    Page,
    PageActionBar,
    PageBlock,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { detailPageRouteLoader } from '@/vdb/framework/page/detail-page-route-loader.js';
import { dropUnchangedTranslationRows } from '@/vdb/framework/page/strip-unchanged-translations.js';
import { useDetailPage } from '@/vdb/framework/page/use-detail-page.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { FocusIcon } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { PageStoreLabel } from '../../../common/page-store-label.js';
import { StoreSearchScope } from '../../../common/store-search-scope.js';
import { getLocationStoreScope, storeSearchRouteOptions } from '../../../common/store-search.js';

import { assetDetailDocument, assetUpdateDocument } from './assets.graphql.js';
import { AssetTagsEditor } from './components/asset-tags-editor.js';

const pageId = 'asset-detail';

function getFileExtension(value: string | null | undefined) {
    const fileName = value?.split(/[?#]/)[0]?.split('/').pop()?.trim();
    if (!fileName) {
        return undefined;
    }
    const match = /\.([a-z0-9]+)$/i.exec(fileName);
    return match?.[1]?.toLowerCase();
}

function hasConflictingExtension(name: string | null | undefined, sourceExtension: string | undefined) {
    const nameExtension = getFileExtension(name);
    return sourceExtension != null && nameExtension != null && nameExtension !== sourceExtension;
}

export const Route = createFileRoute('/_authenticated/_assets/assets_/$id')({
    component: AssetDetailRoute,
    staticData: {
        pendingSkeleton: {
            pageId,
            blocks: [
                { column: 'main', blockId: 'asset-name', translated: true },
                { column: 'main', blockId: 'asset-preview', content: 'media' },
                { column: 'main', blockId: 'custom-fields', content: 'custom-fields', entityType: 'Asset' },
                { column: 'side', blockId: 'asset-properties', content: 'list', rows: 5 },
                { column: 'side', blockId: 'asset-size', content: 'list', rows: 2 },
                { column: 'side', blockId: 'asset-tags', content: 'list', rows: 3 },
            ],
        },
    },
    ...storeSearchRouteOptions,
    loader: detailPageRouteLoader({
        pageId,
        queryDocument: assetDetailDocument,
        localScope: getLocationStoreScope,
        breadcrumb(isNew, entity) {
            return [
                { path: '/assets', label: <Trans>Assets</Trans> },
                isNew ? <Trans>New asset</Trans> : (entity?.name ?? ''),
            ];
        },
    }),
    errorComponent: ({ error }) => <ErrorPage error={error} />,
});

/** The asset page reads and saves the asset in the Store of its `store` search param. */
function AssetDetailRoute() {
    return (
        <StoreSearchScope>
            <AssetDetailPage />
        </StoreSearchScope>
    );
}

function AssetDetailPage() {
    const params = Route.useParams();
    const { t } = useLingui();

    const imageRef = useRef<HTMLImageElement>(null);
    const [size, setSize] = useState<PreviewPreset>('medium');
    const [width, setWidth] = useState(0);
    const [height, setHeight] = useState(0);
    const [settingFocalPoint, setSettingFocalPoint] = useState(false);
    const { form, submitHandler, entity, isPending, refreshEntity } = useDetailPage({
        pageId,
        queryDocument: assetDetailDocument,
        updateDocument: assetUpdateDocument,
        transformUpdateInput: dropUnchangedTranslationRows((): UseFormReturn<any> => form),
        setValuesForUpdate: entity => {
            // Handle legacy assets without translations
            const translations =
                entity.translations && entity.translations.length > 0
                    ? entity.translations.map(t => ({
                          id: t.id,
                          languageCode: t.languageCode,
                          name: t.name,
                      }))
                    : [
                          {
                              languageCode: entity.languageCode,
                              name: entity.name,
                          },
                      ];
            return {
                id: entity.id,
                focalPoint: entity.focalPoint,
                translations,
                tags: entity.tags?.map(tag => tag.value) ?? [],
                customFields: entity.customFields,
            };
        },
        params: { id: params.id },
        onSuccess: async () => {
            toast(t`Successfully updated asset`);
            form.reset(form.getValues());
        },
        onError: err => {
            toast(t`Failed to update asset`, {
                description: err instanceof Error ? err.message : 'Unknown error',
            });
        },
    });

    const updateDimensions = () => {
        if (!imageRef.current) return;
        const img = imageRef.current;
        const imgWidth = img.naturalWidth;
        const imgHeight = img.naturalHeight;
        setWidth(imgWidth);
        setHeight(imgHeight);
    };

    if (!entity) {
        return null;
    }

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        const sourceExtension = getFileExtension(entity.source);
        const sourceExtensionLabel = sourceExtension ? `.${sourceExtension}` : '';
        const translations = form.getValues('translations') ?? [];
        const conflictingTranslations = translations
            .map((translation: any, index: number) => ({ translation, index }))
            .filter(({ translation }) => hasConflictingExtension(translation?.name, sourceExtension));

        if (conflictingTranslations.length > 0) {
            event.preventDefault();
            conflictingTranslations.forEach(({ index }) => {
                form.setError(`translations.${index}.name` as any, {
                    type: 'validate',
                    message: t`The display name can omit the extension or keep ${sourceExtensionLabel}. It cannot use a different file extension.`,
                });
            });
            toast.error(t`Asset name extension does not match the source file`, {
                description: t`Use ${sourceExtensionLabel} or remove the extension from the display name.`,
            });
            return;
        }

        submitHandler(event);
    };

    return (
        <Page pageId={pageId} form={form} submitHandler={handleSubmit} entity={entity}>
            <PageTitle>
                <Trans>Edit asset</Trans>
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="store-label">
                    <PageStoreLabel />
                </ActionBarItem>
                <ActionBarItem itemId="save-button" requiresPermission={['UpdateCatalog', 'UpdateAsset']}>
                    <Button type="submit" disabled={!form.formState.isDirty || isPending}>
                        <Trans>Update</Trans>
                    </Button>
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <PageBlock column="main" blockId="asset-name">
                    <TranslatableFormFieldWrapper
                        control={form.control}
                        name="name"
                        label={<Trans>Display name</Trans>}
                        description={
                            <Trans>
                                The source file remains unchanged. Keep the original extension or omit it.
                            </Trans>
                        }
                        render={({ field }) => <Input {...field} />}
                    />
                </PageBlock>
                <PageBlock column="main" blockId="asset-preview">
                    <div className="relative flex items-center justify-center bg-muted/30 rounded-lg min-h-[300px] overflow-auto resize-y">
                        <AssetFocalPointEditor
                            width={width}
                            height={height}
                            settingFocalPoint={settingFocalPoint}
                            focalPoint={entity.focalPoint ?? { x: 0.5, y: 0.5 }}
                            onFocalPointChange={point => {
                                form.setValue('focalPoint.x', point.x, { shouldDirty: true });
                                form.setValue('focalPoint.y', point.y, { shouldDirty: true });
                                setSettingFocalPoint(false);
                            }}
                            onCancel={() => {
                                setSettingFocalPoint(false);
                            }}
                        >
                            <VendureImage
                                ref={imageRef}
                                asset={entity}
                                preset={size || undefined}
                                useFocalPoint={true}
                                onLoad={updateDimensions}
                                className="max-w-full object-contain"
                            />
                        </AssetFocalPointEditor>
                    </div>
                </PageBlock>
                <CustomFieldsPageBlock column="main" entityType={'Asset'} control={form.control} />
                <PageBlock column="side" blockId="asset-properties">
                    <AssetProperties asset={entity} />
                </PageBlock>
                <PageBlock column="side" blockId="asset-size">
                    <div className="flex flex-col gap-2">
                        <AssetPreviewSelector size={size} setSize={setSize} width={width} height={height} />
                        <div className="flex items-center gap-2">
                            <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                onClick={() => setSettingFocalPoint(true)}
                                aria-label={t`Edit focal point`}
                            >
                                <FocusIcon className="h-4 w-4" />
                            </Button>
                            <div className="text-sm text-muted-foreground">
                                <Label>
                                    <Trans>Focal Point</Trans>
                                </Label>
                                <div className="text-sm text-muted-foreground">
                                    {form.getValues().focalPoint?.x != null &&
                                    form.getValues().focalPoint?.y != null ? (
                                        `${form.getValues().focalPoint?.x.toFixed(2)}, ${form.getValues().focalPoint?.y.toFixed(2)}`
                                    ) : (
                                        <Trans>Not set</Trans>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </PageBlock>
                <PageBlock column="side" blockId="asset-tags">
                    <AssetTagsEditor
                        selectedTags={form.watch('tags') || []}
                        onTagsChange={tags => {
                            form.setValue('tags', tags, { shouldDirty: true });
                        }}
                        onTagsUpdated={() => {
                            // Refresh the asset entity to get updated tag values
                            refreshEntity();
                        }}
                        disabled={isPending}
                    />
                </PageBlock>
            </PageLayout>
        </Page>
    );
}
