import { Injectable } from '@nestjs/common';
import {
    AssetListOptions,
    AssignAssetsToChannelInput,
    CreateAssetInput,
    DeletionResponse,
    DeletionResult,
    LanguageCode,
    LogicalOperator,
    Permission,
    UpdateAssetInput,
} from '@vendure/common/lib/generated-types';
import { omit } from '@vendure/common/lib/omit';
import { ID, PaginatedList, Type } from '@vendure/common/lib/shared-types';
import { notNullOrUndefined } from '@vendure/common/lib/shared-utils';
import { unique } from '@vendure/common/lib/unique';
import { ReadStream } from 'fs';
import { IncomingMessage } from 'http';
import mime from 'mime-types';
import path from 'path';
import { Readable } from 'stream';
import { In, IsNull } from 'typeorm';
import { FindOneOptions } from 'typeorm/find-options/FindOneOptions';
import { camelCase } from 'typeorm/util/StringUtils';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { Instrument } from '../../common';
import { isGraphQlErrorResult } from '../../common/error/error-result';
import { EntityNotFoundError, ForbiddenError, InternalServerError } from '../../common/error/errors';
import { MimeTypeError } from '../../common/error/generated-graphql-admin-errors';
import { ChannelAware } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { getDataSource } from '../../connection/get-data-source';
import { readsSellerRowsOnly } from '../../connection/seller-read-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { AssetTranslation } from '../../entity/asset/asset-translation.entity';
import { AssetUsage } from '../../entity/asset/asset-usage';
import { Asset } from '../../entity/asset/asset.entity';
import { OrderableAsset } from '../../entity/asset/orderable-asset.entity';
import { VendureEntity } from '../../entity/base/base.entity';
import { Collection } from '../../entity/collection/collection.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Product } from '../../entity/product/product.entity';
import { EventBus } from '../../event-bus/event-bus';
import { AssetEvent } from '../../event-bus/events/asset-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { StoredMedia, StoredMediaService } from '../helpers/stored-media/stored-media.service';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import {
    getDefaultCreateOwner,
    getReadableOwners,
    getStoreIdOfRead,
    isReadableOwned,
    readableOrUndefined,
} from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';
import { getReadStoreId, getStoreScope } from '../helpers/utils/store-scope';

import { ChannelService } from './channel.service';
import { RoleService } from './role.service';
import { TagService } from './tag.service';

/**
 * @description
 * Certain entities (Product, ProductVariant, Collection) use this interface
 * to model a featured asset and then a list of assets with a defined order.
 *
 * @docsCategory services
 * @docsPage AssetService
 */
export interface EntityWithAssets extends VendureEntity {
    featuredAsset: Asset | null;
    assets: OrderableAsset[];
}

/**
 * @description
 * Used when updating entities which implement {@link EntityWithAssets}.
 *
 * @docsCategory services
 * @docsPage AssetService
 */
export interface EntityAssetInput {
    assetIds?: ID[] | null;
    featuredAssetId?: ID | null;
}

/**
 * @description
 * Contains methods relating to {@link Asset} entities.
 *
 * @docsCategory services
 * @docsWeight 0
 */
@Injectable()
@Instrument()
export class AssetService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
        private tagService: TagService,
        private channelService: ChannelService,
        private roleService: RoleService,
        private customFieldRelationService: CustomFieldRelationService,
        private readonly translatableSaver: TranslatableSaver,
        private readonly translator: TranslatorService,
        private readonly requestContextService: RequestContextService,
        private readonly storedMediaService: StoredMediaService,
        private readonly ownerAccessChecker: OwnerAccessChecker,
    ) {}

    findOne(
        ctx: RequestContext,
        id: ID,
        relations?: RelationPaths<Asset>,
    ): Promise<Translated<Asset> | undefined> {
        return this.connection
            .findOneInChannel(ctx, Asset, id, getStoreIdOfRead(ctx), {
                relations: relations ?? [],
            })
            .then(result =>
                result?.usage === AssetUsage.LIBRARY && isReadableOwned(ctx, result)
                    ? this.translator.translate(result, ctx)
                    : undefined,
            );
    }

    findAll(
        ctx: RequestContext,
        options?: AssetListOptions,
        relations?: RelationPaths<Asset>,
    ): Promise<PaginatedList<Translated<Asset>>> {
        const qb = this.listQueryBuilder.build(Asset, options, {
            ctx,
            relations: [...(relations ?? []), 'tags'],
            channelId: getStoreIdOfRead(ctx),
            owners: getReadableOwners(ctx),
        });
        qb.andWhere('asset.usage = :usage', { usage: AssetUsage.LIBRARY });
        const tags = options?.tags;
        if (tags && tags.length) {
            const operator = options?.tagsOperator ?? LogicalOperator.AND;
            const subquery = getDataSource(qb)
                .createQueryBuilder()
                .select('asset.id')
                .from(Asset, 'asset')
                .leftJoin('asset.tags', 'tags')
                .where('tags.value IN (:...tags)');

            if (operator === LogicalOperator.AND) {
                subquery.groupBy('asset.id').having('COUNT(asset.id) = :tagCount');
            }

            qb.andWhere(`asset.id IN (${subquery.getQuery()})`).setParameters({
                tags,
                tagCount: tags.length,
            });
        }
        return qb.getManyAndCount().then(([items, totalItems]) => ({
            items: items.map(asset => this.translator.translate(asset, ctx)),
            totalItems,
        }));
    }

    async getFeaturedAsset<T extends Omit<EntityWithAssets, 'assets'>>(
        ctx: RequestContext,
        entity: T,
    ): Promise<Asset | undefined> {
        const entityType: Type<T> = Object.getPrototypeOf(entity).constructor;
        let entityWithFeaturedAsset: T | undefined;

        const findOptions = { relations: ['featuredAsset'], loadEagerRelations: false };
        const storeScope = getStoreScope(this.connection.rawConnection.getMetadata(entityType));
        const isStoreScoped = storeScope === 'storeAware' || storeScope === 'storeRecord';
        // A global admin context reads StoreAware entities and Store records of every Store
        const readStoreId = isStoreScoped ? getReadStoreId(ctx) : undefined;
        // A Seller context reads its own rows, with or without a Store (see getStoreIdOfRead())
        if (readStoreId != null || (isStoreScoped && readsSellerRowsOnly(ctx))) {
            entityWithFeaturedAsset = await this.connection.findOneInStore(
                ctx,
                entityType,
                entity.id,
                readStoreId,
                findOptions,
            );
        } else if (!isStoreScoped && this.channelService.isChannelAware(entity)) {
            // Any other ChannelAware entity. Product and Collection rows are keyed by Store, which has
            // its Channel's id
            entityWithFeaturedAsset = await this.connection.findOneInChannel(
                ctx,
                entityType as Type<T & ChannelAware>,
                entity.id,
                ctx.channelId,
                findOptions,
            );
        } else {
            entityWithFeaturedAsset = await this.connection
                .getRepository(ctx, entityType)
                .findOne({
                    where: { id: entity.id },
                    relations: {
                        featuredAsset: true,
                    },
                    loadEagerRelations: false,
                    // TODO: satisfies
                } as FindOneOptions<T>)
                .then(result => result ?? undefined);
        }
        const featuredAsset = entityWithFeaturedAsset?.featuredAsset;
        // A shared entity can have a featured Asset owned by one Store, which other Stores do not see
        return readableOrUndefined(ctx, featuredAsset);
    }

    /**
     * @description
     * Returns the Assets of an entity which has a well-ordered list of Assets, such as Product,
     * ProductVariant or Collection.
     */
    async getEntityAssets<T extends EntityWithAssets>(
        ctx: RequestContext,
        entity: T,
    ): Promise<Asset[] | undefined> {
        let orderableAssets = entity.assets;
        if (!orderableAssets) {
            const entityType: Type<EntityWithAssets> = Object.getPrototypeOf(entity).constructor;
            // Only the host entity's id is matched here: the caller has already checked that the
            // context may read it. The Assets are limited to those the context may read.
            const qb = this.connection
                .getRepository(ctx, entityType)
                .createQueryBuilder('entity')
                .leftJoinAndSelect('entity.assets', 'orderable_asset')
                .leftJoinAndSelect('orderable_asset.asset', 'asset')
                .leftJoinAndSelect('asset.translations', 'asset_translations')
                .leftJoinAndSelect('asset.channels', 'asset_channel')
                .where('entity.id = :id', { id: entity.id });
            // A Seller context reads its own Assets, which are in no Channel: isReadableOwned() limits them
            if (!ctx.isSellerContext) {
                qb.andWhere('asset_channel.id = :channelId', { channelId: ctx.storeId });
            }
            const entityWithAssets = await qb.getOne();

            orderableAssets = (entityWithAssets?.assets ?? []).filter(oa => isReadableOwned(ctx, oa.asset));
        } else if (0 < orderableAssets.length) {
            // the Assets are already loaded, but we need to limit them by Channel
            if (orderableAssets.every(oa => oa.asset?.channels)) {
                orderableAssets = orderableAssets.filter(oa => this.isOrderableAssetInChannel(ctx, oa));
            } else {
                const assetsQb = this.connection
                    .getRepository(ctx, Asset)
                    .createQueryBuilder('asset')
                    .leftJoinAndSelect('asset.channels', 'asset_channel')
                    .where('asset.id IN (:...ids)', { ids: orderableAssets.map(a => a.assetId) });
                if (!ctx.isSellerContext) {
                    assetsQb.andWhere('asset_channel.id = :channelId', { channelId: ctx.storeId });
                }
                const assetsInChannel = await assetsQb.getMany();

                orderableAssets = orderableAssets.filter(
                    oa =>
                        !!assetsInChannel.find(a => idsAreEqual(a.id, oa.assetId) && isReadableOwned(ctx, a)),
                );
            }
        } else {
            orderableAssets = [];
        }
        return orderableAssets.sort((a, b) => a.position - b.position).map(a => a.asset);
    }

    async updateFeaturedAsset<T extends EntityWithAssets>(
        ctx: RequestContext,
        entity: T,
        input: EntityAssetInput,
    ): Promise<T> {
        const { assetIds, featuredAssetId } = input;
        if (featuredAssetId === null) {
            entity.featuredAsset = null;
            return entity;
        }
        if (assetIds && assetIds.length === 0) {
            // An empty list only removes the Assets of the current Channel, so a featured Asset
            // of another Channel is kept. See #5629
            if (!(await this.isFeaturedAssetOfOtherChannel(ctx, entity))) {
                entity.featuredAsset = null;
            }
            return entity;
        }
        if (featuredAssetId === undefined) {
            return entity;
        }
        const featuredAsset = await this.findOne(ctx, featuredAssetId);
        if (featuredAsset) {
            entity.featuredAsset = featuredAsset;
        }
        return entity;
    }

    /**
     * @description
     * Updates the assets / featuredAsset of an entity, ensuring that only valid assetIds are used.
     */
    async updateEntityAssets<T extends EntityWithAssets>(
        ctx: RequestContext,
        entity: T,
        input: EntityAssetInput,
    ): Promise<T> {
        if (!entity.id) {
            throw new InternalServerError('error.entity-must-have-an-id');
        }
        const { assetIds } = input;
        if (assetIds && assetIds.length) {
            const assets = await this.connection.findByIdsInChannel(
                ctx,
                Asset,
                assetIds,
                getStoreIdOfRead(ctx),
                {},
            );
            const sortedAssets = assetIds
                .map(id => assets.find(a => idsAreEqual(a.id, id)))
                .filter(asset => asset?.usage === AssetUsage.LIBRARY && isReadableOwned(ctx, asset))
                .filter(notNullOrUndefined);
            const { removed, kept } = await this.removeExistingOrderableAssets(ctx, entity);
            if (sortedAssets.length > 0) {
                const positions = this.getPositionsForChannelAssets(removed, kept, sortedAssets.length);
                entity.assets = [
                    ...kept,
                    ...(await this.createOrderableAssets(ctx, entity, sortedAssets, positions)),
                ];
            } else {
                entity.assets = kept;
            }
        } else if (assetIds && assetIds.length === 0) {
            const { kept } = await this.removeExistingOrderableAssets(ctx, entity);
            entity.assets = kept;
        }
        return entity;
    }

    /**
     * @description
     * Create an Asset based on a file uploaded via the GraphQL API. The file should be uploaded
     * using the [GraphQL multipart request specification](https://github.com/jaydenseric/graphql-multipart-request-spec),
     * e.g. using the [apollo-upload-client](https://github.com/jaydenseric/apollo-upload-client) npm package.
     *
     * See the [Uploading Files docs](/developer-guide/uploading-files) for an example of usage.
     */
    async create(ctx: RequestContext, input: CreateAssetInput): Promise<Translated<Asset> | MimeTypeError> {
        const upload = await input.file;
        const storedMedia = await this.storedMediaService.storeUpload(ctx, upload);
        if (isGraphQlErrorResult(storedMedia)) {
            return storedMedia;
        }
        const cleanup = this.storedMediaService.registerRollbackCleanup(ctx, storedMedia);
        try {
            const result = await this.createAssetInternal(
                ctx,
                storedMedia,
                upload.filename,
                input.customFields,
                input.translations,
            );
            await this.customFieldRelationService.updateRelations(ctx, Asset, input, result);
            if (input.tags) {
                const tags = await this.tagService.valuesToTags(ctx, input.tags);
                result.tags = tags;
                await this.connection.getRepository(ctx, Asset).save(result);
            }
            const translatedAsset = this.translator.translate(result, ctx);
            await this.eventBus.publish(new AssetEvent(ctx, translatedAsset, 'created', input));
            return translatedAsset;
        } catch (error) {
            await cleanup();
            throw error;
        }
    }

    /**
     * Creates an Asset used by an internal system feature. System Assets are excluded from
     * ordinary Asset queries and are managed through their owning domain operation.
     *
     * @internal
     */
    async createSystemAsset(
        ctx: RequestContext,
        uploadInput: CreateAssetInput['file'],
        options: { imageOnly?: boolean } = {},
    ): Promise<Translated<Asset> | MimeTypeError> {
        const upload = await uploadInput;
        const storedMedia = await this.storedMediaService.storeUpload(ctx, upload, options);
        if (isGraphQlErrorResult(storedMedia)) {
            return storedMedia;
        }
        const cleanup = this.storedMediaService.registerRollbackCleanup(ctx, storedMedia);
        try {
            const result = await this.createAssetInternal(
                ctx,
                storedMedia,
                upload.filename,
                undefined,
                undefined,
                AssetUsage.SYSTEM,
            );
            const translatedAsset = this.translator.translate(result, ctx);
            await this.eventBus.publish(
                new AssetEvent(ctx, translatedAsset, 'created', { file: uploadInput }),
            );
            return translatedAsset;
        } catch (error) {
            await cleanup();
            throw error;
        }
    }

    /** @internal */
    async deleteSystemAsset(ctx: RequestContext, asset: Asset): Promise<void> {
        if (asset.usage !== AssetUsage.SYSTEM) {
            throw new InternalServerError('Cannot delete a library Asset through a system owner');
        }
        await this.deleteUnconditional(ctx, [asset]);
    }

    /**
     * @description
     * Updates the name, focalPoint, tags & custom fields of an Asset.
     */
    async update(ctx: RequestContext, input: UpdateAssetInput): Promise<Translated<Asset>> {
        // Ensure the entity belongs to the active channel, and that the context may edit it.
        const asset = await this.connection.getEntityOrThrow(ctx, Asset, input.id, {
            channelId: getStoreIdOfRead(ctx),
        });
        if (asset.usage !== AssetUsage.LIBRARY || !isReadableOwned(ctx, asset)) {
            throw new EntityNotFoundError('Asset', input.id);
        }
        await this.ownerAccessChecker.assertCanEdit(ctx, asset, [
            Permission.UpdateCatalog,
            Permission.UpdateAsset,
        ]);
        if (input.focalPoint) {
            const to3dp = (x: number) => +x.toFixed(3);
            input.focalPoint.x = to3dp(input.focalPoint.x);
            input.focalPoint.y = to3dp(input.focalPoint.y);
        }
        patchEntity(asset, omit(input, ['tags', 'name', 'translations']));
        if (input.tags) {
            asset.tags = await this.tagService.valuesToTags(ctx, input.tags);
        }
        // Handle translations
        const translationsInput = input.translations ?? [];
        // For backward compatibility: if name is provided without translations, update the current language translation
        if (input.name != null && !translationsInput.some(t => t.languageCode === ctx.languageCode)) {
            translationsInput.push({ languageCode: ctx.languageCode, name: input.name });
        }
        // Save asset first to ensure it exists for translation foreign key, and so that
        // updateRelations() sees the freshly-patched scalar custom fields when it reloads
        // the entity from the DB.
        const savedAsset = await this.connection.getRepository(ctx, Asset).save(asset);
        await this.customFieldRelationService.updateRelations(ctx, Asset, input, asset);
        if (translationsInput.length > 0) {
            await this.translatableSaver.update({
                ctx,
                input: { id: savedAsset.id, translations: translationsInput },
                entityType: Asset,
                translationType: AssetTranslation,
            });
        }
        const translatedAsset = await this.findOne(ctx, savedAsset.id);
        if (!translatedAsset) {
            throw new EntityNotFoundError('Asset', savedAsset.id);
        }
        await this.eventBus.publish(new AssetEvent(ctx, translatedAsset, 'updated', input));
        return translatedAsset;
    }

    /**
     * @description
     * Deletes an Asset after performing checks to ensure that the Asset is not currently in use
     * by a Product, ProductVariant or Collection.
     */
    async delete(
        ctx: RequestContext,
        ids: ID[],
        force: boolean = false,
        deleteFromAllChannels: boolean = false,
    ): Promise<DeletionResponse> {
        const assets = (
            await this.connection.findByIdsInChannel(ctx, Asset, ids, getStoreIdOfRead(ctx), {
                relations: ['channels'],
            })
        ).filter(asset => asset.usage === AssetUsage.LIBRARY && isReadableOwned(ctx, asset));
        let channelsOfAssets: ID[] = [];
        assets.forEach(a => a.channels.forEach(c => channelsOfAssets.push(c.id)));
        channelsOfAssets = unique(channelsOfAssets);
        const usageCount = {
            products: 0,
            variants: 0,
            collections: 0,
        };
        for (const asset of assets) {
            const references = await this.findAssetReferences(ctx, asset);
            usageCount.products += references.products.length;
            usageCount.variants += references.variants.length;
            usageCount.collections += references.collections.length;
        }
        const hasUsages = !!(usageCount.products || usageCount.variants || usageCount.collections);
        if (hasUsages && !force) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.asset-to-be-deleted-is-featured', {
                    assetCount: assets.length,
                    products: usageCount.products,
                    variants: usageCount.variants,
                    collections: usageCount.collections,
                }),
            };
        }
        const hasDeleteAllPermission = await this.hasDeletePermissionForChannels(ctx, channelsOfAssets);
        if (deleteFromAllChannels && !hasDeleteAllPermission) {
            throw new ForbiddenError();
        }
        if (!deleteFromAllChannels) {
            // A Store-owned Asset is visible only in its Store, so deleting it there, or in a global
            // context, deletes it. A global Asset is removed from the active Channel only, and is
            // deleted when that was its only Channel.
            const storeAssets: Asset[] = [];
            for (const asset of assets) {
                if (
                    asset.ownerStoreId != null &&
                    (await this.ownerAccessChecker.canEdit(ctx, asset, [
                        Permission.DeleteCatalog,
                        Permission.DeleteAsset,
                    ]))
                ) {
                    storeAssets.push(asset);
                }
            }
            const sharedAssets = assets.filter(asset => !storeAssets.includes(asset));
            await Promise.all(
                sharedAssets.map(async asset => {
                    // While Channels exist, the Store's assignment is its Channel's assignment.
                    const channelId = ctx.store?.id ?? ctx.channelId;
                    if (channelId != null) {
                        await this.channelService.removeFromChannels(ctx, Asset, asset.id, [channelId]);
                    }
                    await this.eventBus.publish(new AssetEvent(ctx, asset, 'updated', asset.id));
                }),
            );
            const isOnlyChannel = channelsOfAssets.length === 1;
            const toDelete = isOnlyChannel ? assets : storeAssets;
            if (toDelete.length) {
                await this.deleteUnconditional(ctx, toDelete);
            }
            return {
                result: DeletionResult.DELETED,
            };
        }
        // This leaves us with deleteFromAllChannels with force or deleteFromAllChannels with no current usages
        await Promise.all(
            assets.map(async asset => {
                await this.channelService.removeFromChannels(ctx, Asset, asset.id, channelsOfAssets);
            }),
        );
        return this.deleteUnconditional(ctx, assets);
    }

    async assignToChannel(
        ctx: RequestContext,
        input: AssignAssetsToChannelInput,
    ): Promise<Array<Translated<Asset>>> {
        const hasPermission = await this.roleService.userHasPermissionOn(
            ctx,
            { storeId: input.channelId },
            Permission.UpdateCatalog,
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        return this.assignToChannelUnchecked(ctx, input);
    }

    /**
     * @description
     * Assigns the Assets to the Channel, as {@link AssetService.assignToChannel} does, but checks
     * no permission. The caller must already have checked a permission in the target Channel that
     * covers the Assets. `ProductService.assignProductsToChannel()` and
     * `CollectionService.assignCollectionsToChannel()` use it for the Assets of the Products and
     * Collections they assign, after checking the Product or Collection permission. Plugins use
     * {@link AssetService.assignToChannel}.
     *
     * @internal
     */
    async assignToChannelUnchecked(
        ctx: RequestContext,
        input: AssignAssetsToChannelInput,
    ): Promise<Array<Translated<Asset>>> {
        const assets = (
            await this.connection.findByIdsInChannel(ctx, Asset, input.assetIds, getStoreIdOfRead(ctx), {})
        ).filter(asset => asset.usage === AssetUsage.LIBRARY && isReadableOwned(ctx, asset));
        await Promise.all(
            assets.map(async asset => {
                await this.channelService.assignToChannels(ctx, Asset, asset.id, [input.channelId]);
                return await this.eventBus.publish(new AssetEvent(ctx, asset, 'updated', asset.id));
            }),
        );
        const updatedAssets = await this.connection.findByIdsInChannel(
            ctx,
            Asset,
            assets.map(a => a.id),
            getStoreIdOfRead(ctx),
            {},
        );
        return updatedAssets.map(asset => this.translator.translate(asset, ctx));
    }

    /**
     * @description
     * Create an Asset from a file stream, for example to create an Asset during data import.
     */
    async createFromFileStream(
        stream: ReadStream,
        ctx?: RequestContext,
    ): Promise<Translated<Asset> | MimeTypeError>;
    async createFromFileStream(
        stream: Readable,
        filePath: string,
        ctx?: RequestContext,
    ): Promise<Translated<Asset> | MimeTypeError>;
    async createFromFileStream(
        stream: ReadStream | Readable,
        maybeFilePathOrCtx?: string | RequestContext,
        maybeCtx?: RequestContext,
    ): Promise<Translated<Asset> | MimeTypeError> {
        const { assetImportStrategy } = this.configService.importExportOptions;
        const filePathFromArgs =
            maybeFilePathOrCtx instanceof RequestContext ? undefined : maybeFilePathOrCtx;
        const filePath = stream instanceof ReadStream ? stream.path : filePathFromArgs;
        if (typeof filePath === 'string') {
            const filename = path.basename(filePath).split('?')[0];
            const mimetype = this.getMimeType(stream, filename);
            const ctx =
                maybeFilePathOrCtx instanceof RequestContext
                    ? maybeFilePathOrCtx
                    : maybeCtx instanceof RequestContext
                      ? maybeCtx
                      : await this.requestContextService.create({
                            apiType: 'admin',
                            // A context in the default Channel is global, so the Asset is global
                            channelOrToken: await this.channelService.getDefaultChannel(),
                        });
            const storedMedia = await this.storedMediaService.storeStream(ctx, stream, filename, mimetype);
            if (isGraphQlErrorResult(storedMedia)) {
                return storedMedia;
            }
            const cleanup = this.storedMediaService.registerRollbackCleanup(ctx, storedMedia);
            try {
                const result = await this.createAssetInternal(ctx, storedMedia, filename);
                return this.translator.translate(result, ctx);
            } catch (error) {
                await cleanup();
                throw error;
            }
        } else {
            throw new InternalServerError('error.path-should-be-a-string-got-buffer');
        }
    }

    private getMimeType(stream: Readable, filename: string): string {
        if (stream instanceof IncomingMessage) {
            const contentType = stream.headers['content-type'];
            if (contentType) {
                return contentType;
            }
        }
        return mime.lookup(filename) || 'application/octet-stream';
    }

    /**
     * @description
     * Unconditionally delete given assets.
     * Does not remove assets from channels
     */
    private async deleteUnconditional(ctx: RequestContext, assets: Asset[]): Promise<DeletionResponse> {
        for (const asset of assets) {
            // Create a new asset so that the id is still available
            // after deletion (the .remove() method sets it to undefined)
            const deletedAsset = new Asset(asset);
            await this.connection.getRepository(ctx, Asset).remove(asset);
            await this.storedMediaService.deleteOnCommit(ctx, asset);
            await this.eventBus.publish(new AssetEvent(ctx, deletedAsset, 'deleted', deletedAsset.id));
        }
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * Check if current user has permissions to delete assets from all channels
     */
    private async hasDeletePermissionForChannels(ctx: RequestContext, channelIds: ID[]): Promise<boolean> {
        const permissions = await Promise.all(
            channelIds.map(async channelId => {
                return this.roleService.userHasPermissionOn(
                    ctx,
                    { storeId: channelId },
                    Permission.DeleteCatalog,
                );
            }),
        );
        return !permissions.includes(false);
    }

    private async createAssetInternal(
        ctx: RequestContext,
        storedMedia: StoredMedia,
        filename: string,
        customFields?: { [key: string]: any },
        translations?: Array<{ languageCode: LanguageCode; name?: string | null; customFields?: any }>,
        usage: AssetUsage = AssetUsage.LIBRARY,
    ): Promise<Asset> {
        // Save asset first
        const asset = new Asset({
            ...storedMedia,
            usage,
            focalPoint: null,
            customFields,
        });
        if (usage === AssetUsage.LIBRARY) {
            Object.assign(asset, getDefaultCreateOwner(ctx));
            await this.channelService.assignToCurrentChannel(asset, ctx);
        }
        const savedAsset = await this.connection.getRepository(ctx, Asset).save(asset);

        // Create and save translations with the base relationship set
        // Use the original filename for the default translation name
        const defaultName = filename;
        let assetTranslations: AssetTranslation[];
        if (translations && translations.length > 0) {
            assetTranslations = translations.map(
                t =>
                    new AssetTranslation({
                        languageCode: t.languageCode,
                        name: t.name ?? defaultName,
                        customFields: t.customFields ?? {},
                        base: savedAsset,
                    }),
            );
        } else {
            // Create default translation using context language
            assetTranslations = [
                new AssetTranslation({
                    languageCode: ctx.languageCode ?? this.configService.defaultLanguageCode,
                    name: defaultName,
                    base: savedAsset,
                }),
            ];
        }

        // Save translations
        const savedTranslations = await this.connection
            .getRepository(ctx, AssetTranslation)
            .save(assetTranslations);

        // Return the asset with translations eagerly loaded
        savedAsset.translations = savedTranslations;
        return savedAsset;
    }

    private createOrderableAssets(
        ctx: RequestContext,
        entity: EntityWithAssets,
        assets: Asset[],
        positions: number[],
    ): Promise<OrderableAsset[]> {
        const orderableAssets = assets.map((asset, i) =>
            this.getOrderableAsset(ctx, entity, asset, positions[i]),
        );
        return this.connection.getRepository(ctx, orderableAssets[0].constructor).save(orderableAssets);
    }

    private getOrderableAsset(
        ctx: RequestContext,
        entity: EntityWithAssets,
        asset: Asset,
        position: number,
    ): OrderableAsset {
        const entityIdProperty = this.getHostEntityIdProperty(entity);
        const orderableAssetType = this.getOrderableAssetType(ctx, entity);
        return new orderableAssetType({
            assetId: asset.id,
            position,
            [entityIdProperty]: entity.id,
        });
    }

    /**
     * Returns the positions for the Assets saved in the current Channel. Each saved Asset takes a
     * position freed by a removed OrderableAsset of this Channel, in ascending order. This keeps the
     * kept OrderableAssets of other Channels in their place relative to them. Any remaining Assets
     * go after the highest existing position.
     */
    private getPositionsForChannelAssets(
        removed: OrderableAsset[],
        kept: OrderableAsset[],
        count: number,
    ): number[] {
        const freedPositions = removed.map(oa => oa.position).sort((a, b) => a - b);
        let nextPosition = Math.max(-1, ...[...removed, ...kept].map(oa => oa.position)) + 1;
        return Array.from({ length: count }, (_, i) => freedPositions[i] ?? nextPosition++);
    }

    /**
     * Removes the OrderableAssets of the current Channel. Those of other Channels are not visible in
     * the current Channel, so they are not part of the input and are kept. See #5629
     */
    private async removeExistingOrderableAssets(
        ctx: RequestContext,
        entity: EntityWithAssets,
    ): Promise<{ removed: OrderableAsset[]; kept: OrderableAsset[] }> {
        const propertyName = this.getHostEntityIdProperty(entity);
        const orderableAssetType = this.getOrderableAssetType(ctx, entity);
        const orderableAssets = await this.connection
            .getRepository(ctx, orderableAssetType)
            .createQueryBuilder('orderable_asset')
            .leftJoinAndSelect('orderable_asset.asset', 'asset')
            .leftJoinAndSelect('asset.channels', 'asset_channel')
            .where(`orderable_asset.${propertyName} = :id`, { id: entity.id })
            .getMany();
        const removed: OrderableAsset[] = [];
        const kept: OrderableAsset[] = [];
        for (const orderableAsset of orderableAssets) {
            (this.isOrderableAssetInChannel(ctx, orderableAsset) ? removed : kept).push(orderableAsset);
        }
        if (removed.length) {
            await this.connection.getRepository(ctx, orderableAssetType).delete({
                id: In(removed.map(orderableAsset => orderableAsset.id)),
            });
        }
        return { removed, kept };
    }

    /**
     * Requires `orderableAsset.asset.channels` to be loaded.
     */
    private isOrderableAssetInChannel(ctx: RequestContext, orderableAsset: OrderableAsset): boolean {
        // A Seller context reads its own Assets, which are in no Channel
        return (
            (ctx.isSellerContext ||
                orderableAsset.asset.channels.some(channel => idsAreEqual(channel.id, ctx.storeId))) &&
            isReadableOwned(ctx, orderableAsset.asset)
        );
    }

    /**
     * Returns true when the featured Asset is not in the current Channel. featuredAsset is one column
     * shared by all Channels, so an empty Asset list in one Channel must not clear an Asset from
     * another Channel.
     */
    private async isFeaturedAssetOfOtherChannel(
        ctx: RequestContext,
        entity: EntityWithAssets,
    ): Promise<boolean> {
        if (!entity.id) {
            return false;
        }
        const featuredAsset = await this.getFeaturedAsset(ctx, entity);
        if (!featuredAsset) {
            return false;
        }
        const featuredAssetInChannel = await this.connection.findOneInChannel(
            ctx,
            Asset,
            featuredAsset.id,
            getStoreIdOfRead(ctx),
        );
        return !featuredAssetInChannel || !isReadableOwned(ctx, featuredAssetInChannel);
    }

    private getOrderableAssetType(ctx: RequestContext, entity: EntityWithAssets): Type<OrderableAsset> {
        const assetRelation = this.connection
            .getRepository(ctx, entity.constructor)
            .metadata.relations.find(r => r.propertyName === 'assets');
        if (!assetRelation || typeof assetRelation.type === 'string') {
            throw new InternalServerError('error.could-not-find-matching-orderable-asset');
        }
        return assetRelation.type as Type<OrderableAsset>;
    }

    private getHostEntityIdProperty(entity: EntityWithAssets): string {
        const entityName = entity.constructor.name;
        switch (entityName) {
            case 'Product':
                return 'productId';
            case 'ProductVariant':
                return 'productVariantId';
            case 'Collection':
                return 'collectionId';
            default:
                return `${camelCase(entityName)}Id`;
        }
    }

    /**
     * Find the entities which reference the given Asset as a featuredAsset.
     */
    private async findAssetReferences(
        ctx: RequestContext,
        asset: Asset,
    ): Promise<{ products: Product[]; variants: ProductVariant[]; collections: Collection[] }> {
        const products = await this.connection.getRepository(ctx, Product).find({
            where: {
                featuredAsset: { id: asset.id },
                deletedAt: IsNull(),
            },
        });
        const variants = await this.connection.getRepository(ctx, ProductVariant).find({
            where: {
                featuredAsset: { id: asset.id },
                deletedAt: IsNull(),
            },
        });
        const collections = await this.connection.getRepository(ctx, Collection).find({
            where: {
                featuredAsset: { id: asset.id },
            },
        });
        return { products, variants, collections };
    }
}
