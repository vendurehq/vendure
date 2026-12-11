import { Injectable, OnModuleInit } from '@nestjs/common';
import {
    AssignCollectionsToChannelInput,
    ConfigurableOperation,
    ConfigurableOperationDefinition,
    CreateCollectionInput,
    DeletionResponse,
    DeletionResult,
    JobState,
    LanguageCode,
    MoveCollectionInput,
    Permission,
    PreviewCollectionVariantsInput,
    ProductVariantFilterParameter,
    RemoveCollectionsFromChannelInput,
    UpdateCollectionInput,
} from '@vendure/common/lib/generated-types';
import { pick } from '@vendure/common/lib/pick';
import { ROOT_COLLECTION_NAME } from '@vendure/common/lib/shared-constants';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { merge } from 'rxjs';
import { debounceTime, filter } from 'rxjs/operators';
import { EntityManager, In, InsertQueryBuilder, IsNull, ObjectLiteral, QueryRunner } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { TRANSACTION_MANAGER_KEY } from '../../common/constants';
import {
    EntityNotFoundError,
    ForbiddenError,
    IllegalOperationError,
    InternalServerError,
    UserInputError,
} from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound, idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { readsSellerRowsOnly, restrictToSellerRows } from '../../connection/seller-read-scope';
import { TransactionSubscriber, TransactionSubscriberError } from '../../connection/transaction-subscriber';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { VendureFindOneOptions } from '../../connection/types';
import { CollectionTranslation } from '../../entity/collection/collection-translation.entity';
import { Collection } from '../../entity/collection/collection.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CollectionEvent } from '../../event-bus/events/collection-event';
import { CollectionModificationEvent } from '../../event-bus/events/collection-modification-event';
import { CollectionStoreEvent } from '../../event-bus/events/collection-store-event';
import { ProductEvent } from '../../event-bus/events/product-event';
import { ProductVariantEvent } from '../../event-bus/events/product-variant-event';
import { Job } from '../../job-queue/job';
import { JobQueue } from '../../job-queue/job-queue';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { ChannelAssignmentService } from '../helpers/channel-assignment/channel-assignment.service';
import { ChannelEnabledChecker } from '../helpers/channel-enabled-checker/channel-enabled-checker';
import { ConfigArgService } from '../helpers/config-arg/config-arg.service';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import {
    assertSellerOwnerAllowed,
    OwnerAccessChecker,
} from '../helpers/owner-access-checker/owner-access-checker';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { SlugValidator, ValidateSlugsOptions } from '../helpers/slug-validator/slug-validator';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';
import { moveToIndex } from '../helpers/utils/move-to-index';
import { findInCatalogOfRead } from '../helpers/utils/owner-assignment';
import {
    getDefaultCreateOwner,
    getCatalogStoreIdOfRead,
    isOwnedBySameOwnerOrGlobal,
} from '../helpers/utils/owner-scope';
import { getReadStoreId } from '../helpers/utils/store-scope';

import { AssetService } from './asset.service';
import { BuyerVisibilityService } from './buyer-visibility.service';
import { ChannelService } from './channel.service';
import { RoleService } from './role.service';

/**
 * @description
 * The data of an `apply-collection-filters` job.
 *
 * The job applies the filters of each Collection in the context of its owner: a global context
 * for a global Collection, however many Stores list it, and the owner Store's context for a
 * Store's Collection. So the job names no Channel or Store, and jobs merged by a {@link JobBuffer}
 * stay correct whichever of their `ctx` objects is kept.
 *
 * Before v4.0 the job named a Channel by its token, and ran in that Channel. The token of a job
 * enqueued by an earlier version is ignored.
 *
 * @docsCategory services
 */
export type ApplyCollectionFiltersJobData = {
    // Kept as an object, because plugins which define their own JobBuffer for this queue, such as
    // the AdvancedSearchPlugin, assume that the payload has a ctx property.
    ctx: {
        /**
         * The language of the contexts the job creates: of Collection names in its logs, and of
         * the contexts of the events it publishes.
         */
        languageCode: LanguageCode;
    };
    /**
     * The Collections whose filters are applied. An empty array means every Collection.
     */
    collectionIds: ID[];
    /**
     * When false, the events report every variant of a Collection, not only the changed ones.
     */
    applyToChangedVariantsOnly?: boolean;
};

type CollectionProductVariantJunction = {
    tableName: string;
    collectionIdColumn: string;
    productVariantIdColumn: string;
};

/**
 * `Job.fail()` records only `error.message`, and it goes into a JobRecord column which is a plain
 * `varchar` — 255 characters on most drivers. The message therefore has to name the underlying
 * causes itself, on one line and within that budget, or the job list shows which Collections
 * failed but nothing about why.
 */
const MAX_JOB_ERROR_LENGTH = 250;
const MAX_UNDERLYING_ERROR_LENGTH = 120;

function truncate(value: string, maxLength: number): string {
    if (maxLength <= 3) {
        return '';
    }
    return value.length <= maxLength ? value : `${value.slice(0, maxLength - 3)}...`;
}

function summarizeError(e: unknown): string {
    const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return truncate(message.replace(/\s+/g, ' ').trim(), MAX_UNDERLYING_ERROR_LENGTH);
}

function summarizeCollectionFilterFailures(
    failures: Array<{ id: ID; error: string }>,
    totalCollections: number,
): string {
    const prefix = `Could not apply the filters of ${failures.length} of ${totalCollections} Collections (ids: `;
    const suffix = '). See the preceding errors for details.';
    const details = failures.map(failure => `${String(failure.id)} (${failure.error})`).join(', ');
    return prefix + truncate(details, MAX_JOB_ERROR_LENGTH - prefix.length - suffix.length) + suffix;
}

/**
 * @description
 * Contains methods relating to {@link Collection} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class CollectionService implements OnModuleInit {
    private rootCollection: Translated<Collection> | undefined;
    private applyFiltersQueue: JobQueue<ApplyCollectionFiltersJobData>;
    private applyAllFiltersOnProductUpdates = true;
    private productVariantJunction: CollectionProductVariantJunction | undefined;

    constructor(
        private connection: TransactionalConnection,
        private channelService: ChannelService,
        private assetService: AssetService,
        private listQueryBuilder: ListQueryBuilder,
        private translatableSaver: TranslatableSaver,
        private eventBus: EventBus,
        private jobQueueService: JobQueueService,
        private configService: ConfigService,
        private slugValidator: SlugValidator,
        private configArgService: ConfigArgService,
        private customFieldRelationService: CustomFieldRelationService,
        private translator: TranslatorService,
        private roleService: RoleService,
        private requestContextService: RequestContextService,
        private transactionSubscriber: TransactionSubscriber,
        private ownerAccessChecker: OwnerAccessChecker,
        private channelAssignmentService: ChannelAssignmentService,
        private buyerVisibilityService: BuyerVisibilityService,
        private channelEnabledChecker: ChannelEnabledChecker,
    ) {}

    /**
     * @internal
     */
    async onModuleInit() {
        const productEvents$ = this.eventBus.ofType(ProductEvent);
        const variantEvents$ = this.eventBus.ofType(ProductVariantEvent);

        merge(productEvents$, variantEvents$)
            .pipe(
                filter(() => {
                    if (!this.applyAllFiltersOnProductUpdates) {
                        Logger.debug(
                            `Detected product data change, but skipping applyCollectionFilters because applyAllFiltersOnProductUpdates = false`,
                        );
                        return false;
                    } else {
                        return true;
                    }
                }),
                debounceTime(50),
            )
            // eslint-disable-next-line @typescript-eslint/no-misused-promises
            .subscribe(async event => {
                await this.triggerApplyFiltersJob(event.ctx);
            });

        this.applyFiltersQueue = await this.jobQueueService.createQueue({
            name: 'apply-collection-filters',
            process: job => this.processApplyFiltersJob(job),
        });
    }

    private async processApplyFiltersJob(job: Job<ApplyCollectionFiltersJobData>) {
        // Collections are loaded by id with no Store condition, so a global context will do
        const globalCtx = await this.requestContextService.create({
            apiType: 'admin',
            languageCode: job.data.ctx.languageCode,
            isGlobal: true,
        });
        // The context of each Store which owns a Collection, created once per Store
        const storeContexts = new Map<string, Promise<RequestContext>>();
        let collectionIds = job.data.collectionIds;
        if (collectionIds.length === 0) {
            // An empty array means that all collections should be updated
            const collections = await this.connection.rawConnection
                .getRepository(Collection)
                .createQueryBuilder('collection')
                .select('collection.id', 'id')
                .getRawMany();
            collectionIds = collections.map(c => c.id);
        }
        Logger.verbose(`Processing ${collectionIds.length} Collections`);
        let completed = 0;
        const failures: Array<{ id: ID; error: string }> = [];
        for (const collectionId of collectionIds) {
            if (job.state === JobState.CANCELLED) {
                throw new Error(`Job was cancelled`);
            }
            const collection = await this.connection
                .getEntityOrThrow(globalCtx, Collection, collectionId, { retries: 5, retryDelay: 50 })
                .catch(() => {
                    Logger.warn(`Could not find Collection with id ${collectionId}, skipping`);
                    return undefined;
                });
            completed++;
            if (collection === undefined) {
                continue;
            }
            try {
                const ctx = await this.getOwnerContext(globalCtx, storeContexts, collection.ownerStoreId);
                const affectedVariantIds = await this.applyCollectionFiltersInternal(
                    collection,
                    job.data.applyToChangedVariantsOnly,
                );
                job.setProgress(Math.ceil((completed / collectionIds.length) * 100));
                // To avoid performance issues on huge collections we first split the affected variant ids into chunks
                this.chunkArray(affectedVariantIds, 50000).forEach(chunk =>
                    this.eventBus.publish(new CollectionModificationEvent(ctx, collection, chunk)),
                );
            } catch (e: any) {
                const translatedCollection = this.translator.translate(collection, globalCtx);
                Logger.error(
                    'An error occurred when processing the filters for ' +
                        `the collection "${translatedCollection.name}" (id: ${collection.id})`,
                );
                Logger.error(e.message);
                failures.push({ id: collection.id, error: summarizeError(e) });
            }
        }
        if (failures.length) {
            // The other Collections were still processed, but the contents of these ones are
            // now out of sync with their filters and will stay that way until the job is run
            // again. Failing the job makes that visible, rather than reporting a successful
            // run which silently left stale Collection contents behind.
            throw new Error(summarizeCollectionFilterFailures(failures, collectionIds.length));
        }
        return { processedCollections: completed };
    }

    /**
     * Returns the context of a Collection's owner: the global context for a global Collection,
     * and the owner Store's context for a Store's Collection. A Store's context is kept in
     * storeContexts, also when creating it failed, so it is created at most once per job.
     */
    private getOwnerContext(
        globalCtx: RequestContext,
        storeContexts: Map<string, Promise<RequestContext>>,
        ownerStoreId: ID | null,
    ): Promise<RequestContext> {
        if (ownerStoreId == null) {
            return Promise.resolve(globalCtx);
        }
        const key = String(ownerStoreId);
        let storeCtx = storeContexts.get(key);
        if (!storeCtx) {
            storeCtx = this.createStoreContext(globalCtx, ownerStoreId);
            storeContexts.set(key, storeCtx);
        }
        return storeCtx;
    }

    async findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Collection> & { topLevelOnly?: boolean },
        relations?: RelationPaths<Collection>,
    ): Promise<PaginatedList<Translated<Collection>>> {
        const qb = this.listQueryBuilder.build(Collection, options, {
            relations: relations ?? ['featuredAsset', 'parent', 'channels'],
            storeId: getCatalogStoreIdOfRead(ctx),
            where: { isRoot: false },
            orderBy: { position: 'ASC' },
            ctx,
        });

        if (options?.topLevelOnly === true) {
            qb.innerJoin('collection.parent', 'parent_filter', 'parent_filter.isRoot = :isRoot', {
                isRoot: true,
            });
        }
        if (ctx.apiType === 'shop') {
            // The Shop API leaves out a Collection which is hidden in the Store by a row with
            // `enabled: false`. The Admin API lists it, as a member of the Store.
            const listed = this.channelAssignmentService.storeCatalogConditionOrThrow(
                qb,
                Collection,
                qb.alias,
                ctx.storeId,
                'listed',
                ctx,
            );
            qb.andWhere(listed);
        }

        return qb.getManyAndCount().then(async ([collections, totalItems]) => {
            const items = collections.map(collection =>
                this.translator.translate(collection, ctx, ['parent']),
            );
            return {
                items,
                totalItems,
            };
        });
    }

    async findOne(
        ctx: RequestContext,
        collectionId: ID,
        relations?: RelationPaths<Collection>,
    ): Promise<Translated<Collection> | undefined> {
        const [collection] = await findInCatalogOfRead(ctx, this.connection, Collection, [collectionId], {
            relations: relations ?? ['featuredAsset', 'assets', 'channels', 'parent'],
            loadEagerRelations: true,
        });
        if (!collection) {
            return;
        }
        if (ctx.apiType === 'shop') {
            const listed = await this.channelAssignmentService.getIdsListedInStore(
                ctx,
                Collection,
                [collection.id],
                ctx.storeId,
            );
            if (!listed.has(String(collection.id))) {
                return;
            }
        }
        return this.translator.translate(collection, ctx, ['parent']);
    }

    async findByIds(
        ctx: RequestContext,
        ids: ID[],
        relations?: RelationPaths<Collection>,
    ): Promise<Array<Translated<Collection>>> {
        let collections = await findInCatalogOfRead(ctx, this.connection, Collection, ids, {
            relations: relations ?? ['featuredAsset', 'assets', 'channels', 'parent'],
            loadEagerRelations: true,
        });
        if (ctx.apiType === 'shop' && collections.length) {
            const listed = await this.channelAssignmentService.getIdsListedInStore(
                ctx,
                Collection,
                collections.map(c => c.id),
                ctx.storeId,
            );
            collections = collections.filter(c => listed.has(String(c.id)));
        }
        return collections.map(collection => this.translator.translate(collection, ctx, ['parent']));
    }

    async findOneBySlug(
        ctx: RequestContext,
        slug: string,
        relations?: RelationPaths<Collection>,
    ): Promise<Translated<Collection> | undefined> {
        const id = await this.slugValidator.resolveSlug(ctx, CollectionTranslation, slug);
        return id != null ? this.findOne(ctx, id, relations) : undefined;
    }

    /**
     * @description
     * Returns all configured CollectionFilters, as specified by the {@link CatalogOptions}.
     */
    getAvailableFilters(ctx: RequestContext): ConfigurableOperationDefinition[] {
        return this.configService.catalogOptions.collectionFilters.map(f => f.toGraphQlType(ctx));
    }

    async getParent(ctx: RequestContext, collectionId: ID): Promise<Collection | undefined> {
        const parent = await this.connection
            .getRepository(ctx, Collection)
            .createQueryBuilder('collection')
            .leftJoinAndSelect('collection.translations', 'translation')
            .where(
                qb =>
                    `collection.id = ${qb
                        .subQuery()
                        .select(`${qb.escape('child')}.${qb.escape('parentId')}`)
                        .from(Collection, 'child')
                        .where('child.id = :id', { id: collectionId })
                        .getQuery()}`,
            )
            .getOne();
        if (!parent || !(await this.filterReadable(ctx, [parent])).length) {
            return undefined;
        }
        return this.translator.translate(parent, ctx);
    }

    /**
     * @description
     * Returns the child Collections of the Collection with the given id which the context may read:
     * see {@link CollectionService.getDescendants}.
     */
    async getChildren(ctx: RequestContext, collectionId: ID): Promise<Collection[]> {
        return this.getDescendants(ctx, collectionId, 1);
    }

    /**
     * @description
     * Returns a Map of collection IDs to their product variant counts.
     * This performs a single bulk query to get counts for all provided collection IDs,
     * avoiding N+1 query issues when resolving productVariantCount on multiple collections.
     */
    async getProductVariantCounts(ctx: RequestContext, collectionIds: ID[]): Promise<Map<ID, number>> {
        if (collectionIds.length === 0) {
            return new Map();
        }
        const qb = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('productvariant')
            .select('collection.id', 'collectionId')
            .addSelect('COUNT(DISTINCT productvariant.id)', 'count');
        if (ctx.apiType === 'shop') {
            // Only the variants which the Shop API shows and the active buyer may see, as in
            // Collection.productVariants. This also restricts the query to the active Store.
            await this.channelEnabledChecker.applyToQuery(ctx, qb, ProductVariant, 'productvariant');
            await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, qb, 'productvariant');
        } else if (readsSellerRowsOnly(ctx)) {
            if (!restrictToSellerRows(qb, ctx, 'productvariant')) {
                return this.toCountMap(collectionIds, []);
            }
        } else {
            // A global context without a Store counts the variants of every Store
            const storeId = getCatalogStoreIdOfRead(ctx);
            if (storeId != null) {
                this.channelAssignmentService.restrictToChannel(
                    qb,
                    ProductVariant,
                    'productvariant',
                    storeId,
                );
            }
        }
        const results = await qb
            .innerJoin('productvariant.collections', 'collection', 'collection.id IN (:...collectionIds)', {
                collectionIds,
            })
            .innerJoin('productvariant.product', 'product')
            .andWhere('product.deletedAt IS NULL')
            .andWhere('productvariant.deletedAt IS NULL')
            .groupBy('collection.id')
            .getRawMany<{ collectionId: string; count: string }>();
        return this.toCountMap(collectionIds, results);
    }

    private toCountMap(
        collectionIds: ID[],
        results: Array<{ collectionId: string; count: string }>,
    ): Map<ID, number> {
        const countMap = new Map<ID, number>();
        // Normalize IDs to strings to ensure consistent Map key types,
        // since raw query results return collectionId as string
        for (const id of collectionIds) {
            countMap.set(String(id), 0);
        }
        for (const result of results) {
            countMap.set(String(result.collectionId), Number(result.count));
        }
        return countMap;
    }

    /**
     * @description
     * Returns an array of name/id pairs representing all ancestor Collections up
     * to the Root Collection.
     */
    async getBreadcrumbs(
        ctx: RequestContext,
        collection: Collection,
    ): Promise<Array<{ name: string; id: ID; slug: string }>> {
        const rootCollection = await this.getRootCollection(ctx);
        if (idsAreEqual(collection.id, rootCollection.id)) {
            return [pick(rootCollection, ['id', 'name', 'slug'])];
        }
        const pickProps = pick(['id', 'name', 'slug']);
        const ancestors = await this.getAncestors(collection.id, ctx);
        if (collection.name == null || collection.slug == null) {
            collection = this.translator.translate(
                await this.connection.getEntityOrThrow(ctx, Collection, collection.id),
                ctx,
            );
        }
        return [
            pickProps(rootCollection),
            ...ancestors.map(a => pickProps(a)).reverse(),
            pickProps(collection),
        ];
    }

    /**
     * @description
     * Returns a Map of collection IDs to their breadcrumb arrays. This performs a bounded
     * number of bulk queries (one per tree level present in the batch, not one per collection),
     * avoiding N+1 query issues when resolving breadcrumbs for multiple collections at once.
     */
    async getBreadcrumbsForMany(
        ctx: RequestContext,
        collections: Array<Translated<Collection>>,
    ): Promise<Map<ID, Array<{ name: string; id: ID; slug: string }>>> {
        const result = new Map<ID, Array<{ name: string; id: ID; slug: string }>>();
        if (collections.length === 0) {
            return result;
        }
        const rootCollection = await this.getRootCollection(ctx);
        const pickProps = pick(['id', 'name', 'slug']);
        const nonRootCollections = collections.filter(c => !idsAreEqual(c.id, rootCollection.id));
        if (nonRootCollections.length < collections.length) {
            result.set(rootCollection.id, [pickProps(rootCollection)]);
        }
        const ancestorsByCollectionId = await this.getAncestorsForMany(
            ctx,
            nonRootCollections.map(c => c.id),
        );
        for (const collection of nonRootCollections) {
            const ancestors = ancestorsByCollectionId.get(collection.id) ?? [];
            result.set(collection.id, [
                pickProps(rootCollection),
                ...ancestors.map(a => pickProps(a)).reverse(),
                pickProps(collection),
            ]);
        }
        return result;
    }

    /**
     * @description
     * Returns the Collections which contain a variant of the given Product, of those the context may
     * read (see {@link CollectionService.getDescendants}). In the Shop API, only the variants which
     * the active buyer may see count.
     */
    async getCollectionsByProductId(
        ctx: RequestContext,
        productId: ID,
        publicOnly: boolean,
    ): Promise<Array<Translated<Collection>>> {
        const qb = this.connection
            .getRepository(ctx, Collection)
            .createQueryBuilder('collection')
            .leftJoinAndSelect('collection.translations', 'translation')
            .leftJoin('collection.productVariants', 'variant')
            .where('variant.product = :productId', { productId })
            .groupBy('collection.id, translation.id')
            .orderBy('collection.id', 'ASC');

        if (publicOnly) {
            qb.andWhere('collection.isPrivate = :isPrivate', { isPrivate: false });
        }
        // Not a Collection which holds only variants the active buyer may not see
        await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, qb, 'variant');
        const result = await this.filterReadable(ctx, await qb.getMany());

        return result.map(collection => this.translator.translate(collection, ctx));
    }

    /**
     * @description
     * Returns the descendants of a Collection as a flat array. The depth of the traversal can be limited
     * with the maxDepth argument. So to get only the immediate children, set maxDepth = 1.
     *
     * Since 4.0.0, only the Collections which the context may read are returned: see
     * {@link CollectionService.filterReadable}.
     */
    async getDescendants(
        ctx: RequestContext,
        rootId: ID,
        maxDepth: number = Number.MAX_SAFE_INTEGER,
    ): Promise<Array<Translated<Collection>>> {
        const descendants = await this.filterReadable(
            ctx,
            await this.getAllDescendants(ctx, rootId, maxDepth),
        );
        return descendants.map(c => this.translator.translate(c, ctx));
    }

    /**
     * The whole subtree, whichever Store it is in: deleting a Collection deletes it, and a move
     * must not put a Collection under any of it.
     */
    private async getAllDescendants(
        ctx: RequestContext,
        rootId: ID,
        maxDepth: number = Number.MAX_SAFE_INTEGER,
    ): Promise<Collection[]> {
        const getChildren = async (id: ID, _descendants: Collection[] = [], depth = 1) => {
            const children = await this.connection
                .getRepository(ctx, Collection)
                .find({ where: { parent: { id } }, order: { position: 'ASC' } });
            for (const child of children) {
                _descendants.push(child);
                if (depth < maxDepth) {
                    await getChildren(child.id, _descendants, depth++);
                }
            }
            return _descendants;
        };

        return getChildren(rootId);
    }

    /**
     * @description
     * Returns those of the given Collections which the context may read: in a Store context, those
     * in the Store, and in the Shop API only those which it lists; in a Seller context, the
     * Seller's own; in a global Admin API context, all of them. The root Collection is kept: it is
     * the parent of the top-level Collections of every Store.
     *
     * @since 4.0.0
     */
    async filterReadable<T extends Collection>(ctx: RequestContext, collections: T[]): Promise<T[]> {
        const ids = unique(collections.filter(c => !c.isRoot).map(c => c.id));
        const storeId = getReadStoreId(ctx);
        // A global context outside the Shop API reads every Store's Collections
        if (!ids.length || (storeId == null && !ctx.isSellerContext)) {
            return collections;
        }
        let readable = await this.connection.findInStore(ctx, Collection, storeId, {
            where: { id: In(ids) },
            loadEagerRelations: false,
        });
        if (ctx.apiType === 'shop' && readable.length) {
            const listed = await this.channelAssignmentService.getIdsListedInStore(
                ctx,
                Collection,
                readable.map(c => c.id),
                ctx.storeId,
            );
            readable = readable.filter(c => listed.has(String(c.id)));
        }
        const readableIds = new Set(readable.map(c => String(c.id)));
        return collections.filter(c => c.isRoot || readableIds.has(String(c.id)));
    }

    /**
     * @description
     * Gets the ancestors of a given collection. Note that since ProductCategories are implemented as an adjacency list, this method
     * will produce more queries the deeper the collection is in the tree.
     */
    getAncestors(collectionId: ID): Promise<Collection[]>;
    getAncestors(collectionId: ID, ctx: RequestContext): Promise<Array<Translated<Collection>>>;
    async getAncestors(
        collectionId: ID,
        ctx?: RequestContext,
    ): Promise<Array<Translated<Collection> | Collection>> {
        const getParent = async (id: ID, _ancestors: Collection[] = []): Promise<Collection[]> => {
            const parent = await this.connection
                .getRepository(ctx, Collection)
                .createQueryBuilder()
                .relation(Collection, 'parent')
                .of(id)
                .loadOne();
            if (parent) {
                if (!parent.isRoot) {
                    if (idsAreEqual(parent.id, id)) {
                        Logger.error(
                            `Circular reference detected in Collection tree: Collection ${id} is its own parent`,
                        );
                        return _ancestors;
                    }
                    _ancestors.push(parent);
                    return getParent(parent.id, _ancestors);
                }
            }
            return _ancestors;
        };
        const ancestors = await getParent(collectionId);

        return this.connection
            .getRepository(ctx, Collection)
            .find({ where: { id: In(ancestors.map(c => c.id)) } })
            .then(categories => {
                const resultCategories: Array<Collection | Translated<Collection>> = [];
                ancestors.forEach(a => {
                    const category = categories.find(c => c.id === a.id);
                    if (category) {
                        resultCategories.push(ctx ? this.translator.translate(category, ctx) : category);
                    }
                });
                return resultCategories;
            });
    }

    /**
     * @description
     * Batched version of the ancestor-walking logic used by `getAncestors`. Rather than
     * recursing one query per level for each collection individually, this walks the whole
     * set of collections up the tree one level at a time, so the number of queries is bounded
     * by the deepest collection in the set rather than by (number of collections x depth).
     */
    private async getAncestorsForMany(
        ctx: RequestContext,
        collectionIds: ID[],
    ): Promise<Map<ID, Array<Translated<Collection>>>> {
        const ancestorIdsByCollectionId = new Map<ID, ID[]>();
        collectionIds.forEach(id => ancestorIdsByCollectionId.set(id, []));
        // Tracks every id already visited on each collection's own walk up the tree, so that
        // a multi-node cycle (e.g. A's parent is B, B's parent is A) terminates instead of
        // looping forever - unlike a direct self-parent check, this catches cycles of any length.
        const visitedIdsByCollectionId = new Map<ID, Set<ID>>();
        collectionIds.forEach(id => visitedIdsByCollectionId.set(id, new Set([id])));

        let frontier = new Map<ID, ID>(collectionIds.map(id => [id, id]));
        while (frontier.size > 0) {
            const { parentIdById, isRootById } = await this.loadParentInfoForFrontier(ctx, frontier);
            frontier = this.advanceAncestorFrontier(
                frontier,
                parentIdById,
                isRootById,
                visitedIdsByCollectionId,
                ancestorIdsByCollectionId,
            );
        }

        const allAncestorIds = unique([...ancestorIdsByCollectionId.values()].flat());
        const ancestorEntities = allAncestorIds.length
            ? await this.connection.getRepository(ctx, Collection).find({ where: { id: In(allAncestorIds) } })
            : [];
        const ancestorById = new Map(ancestorEntities.map(c => [c.id, this.translator.translate(c, ctx)]));

        const result = new Map<ID, Array<Translated<Collection>>>();
        for (const [collectionId, ancestorIds] of ancestorIdsByCollectionId) {
            result.set(
                collectionId,
                ancestorIds.map(id => ancestorById.get(id)).filter((c): c is Translated<Collection> => !!c),
            );
        }
        return result;
    }

    /**
     * @description
     * Loads the parentId of every collection currently at the front of the batched ancestor
     * walk, plus the isRoot flag of each of those parents, in two bulk queries.
     */
    private async loadParentInfoForFrontier(
        ctx: RequestContext,
        frontier: Map<ID, ID>,
    ): Promise<{ parentIdById: Map<ID, ID>; isRootById: Map<ID, boolean> }> {
        const idsToLoad = unique([...frontier.values()]);
        const rows = await this.connection.getRepository(ctx, Collection).find({
            select: { id: true, parentId: true },
            where: { id: In(idsToLoad) },
        });
        const parentIdById = new Map(rows.map(r => [r.id, r.parentId] as const));

        const candidateParentIds = unique([...parentIdById.values()].filter((id): id is ID => id != null));
        const parentRows = candidateParentIds.length
            ? await this.connection.getRepository(ctx, Collection).find({
                  select: { id: true, isRoot: true },
                  where: { id: In(candidateParentIds) },
              })
            : [];
        const isRootById = new Map(parentRows.map(r => [r.id, r.isRoot]));
        return { parentIdById, isRootById };
    }

    /**
     * @description
     * Advances the batched ancestor walk by one tree level, returning the next frontier
     * (collection id -> its next-to-load ancestor id). A collection drops out of the frontier
     * once its parent is null, is the root, or has already been visited on that collection's
     * own walk (an ancestor cycle).
     */
    private advanceAncestorFrontier(
        frontier: Map<ID, ID>,
        parentIdById: Map<ID, ID>,
        isRootById: Map<ID, boolean>,
        visitedIdsByCollectionId: Map<ID, Set<ID>>,
        ancestorIdsByCollectionId: Map<ID, ID[]>,
    ): Map<ID, ID> {
        const nextFrontier = new Map<ID, ID>();
        for (const [collectionId, currentId] of frontier) {
            const parentId = parentIdById.get(currentId);
            if (parentId == null) {
                continue;
            }
            const visited = visitedIdsByCollectionId.get(collectionId)!;
            if (visited.has(parentId)) {
                Logger.error(
                    `Circular reference detected in Collection tree: Collection ${collectionId} has an ancestor cycle`,
                );
                continue;
            }
            if (isRootById.get(parentId)) {
                continue;
            }
            visited.add(parentId);
            ancestorIdsByCollectionId.get(collectionId)!.push(parentId);
            nextFrontier.set(collectionId, parentId);
        }
        return nextFrontier;
    }

    async previewCollectionVariants(
        ctx: RequestContext,
        input: PreviewCollectionVariantsInput,
        options?: ListQueryOptions<ProductVariant>,
        relations?: RelationPaths<Collection>,
    ): Promise<PaginatedList<ProductVariant>> {
        const applicableFilters = this.getCollectionFiltersFromInput(input, [], true);
        if (input.parentId && input.inheritFilters) {
            const parentFilters = (await this.findOne(ctx, input.parentId, []))?.filters ?? [];
            const ancestorFilters = await this.getAncestors(input.parentId).then(ancestors =>
                ancestors.reduce(
                    (_filters, c) => [..._filters, ...(c.filters || [])],
                    [] as ConfigurableOperation[],
                ),
            );
            applicableFilters.push(...parentFilters, ...ancestorFilters);
        }
        const customPropertyMap: Record<string, string> = {};
        for (const ownerKey of ['ownerStoreId', 'ownerSellerId'] as const) {
            if (
                this.listQueryBuilder.filterObjectHasProperty<ProductVariantFilterParameter>(
                    options?.filter,
                    ownerKey,
                )
            ) {
                customPropertyMap[ownerKey] = `product.${ownerKey}`;
            }
        }
        let qb = this.listQueryBuilder.build(ProductVariant, options, {
            relations: relations ?? ['taxCategory'],
            channelId: getCatalogStoreIdOfRead(ctx),
            where: { deletedAt: IsNull() },
            ctx,
            customPropertyMap,
            entityAlias: 'productVariant',
        });

        const { collectionFilters } = this.configService.catalogOptions;
        for (const filterType of collectionFilters) {
            const filtersOfType = applicableFilters.filter(f => f.code === filterType.code);
            if (filtersOfType.length) {
                for (const collectionFilter of filtersOfType) {
                    qb = filterType.apply(qb, collectionFilter.args);
                }
            }
        }
        return qb.getManyAndCount().then(([items, totalItems]) => ({
            items,
            totalItems,
        }));
    }

    async create(
        ctx: RequestContext,
        input: CreateCollectionInput,
        slugOptions?: ValidateSlugsOptions,
    ): Promise<Translated<Collection>> {
        const parent = await this.getParentCollection(ctx, input.parentId);
        if (input.parentId && !parent) {
            throw new EntityNotFoundError('Collection', input.parentId);
        }
        // A Collection created in a global context under a Store's Collection belongs to that
        // Store, so the Store's part of the tree stays its own.
        const owner =
            ctx.isGlobal && parent && !parent.isRoot
                ? {
                      ownerStoreId: parent.ownerStoreId ?? null,
                      ownerSellerId: parent.ownerSellerId ?? null,
                  }
                : getDefaultCreateOwner(ctx);
        // A Seller does not own Collections
        assertSellerOwnerAllowed(owner);
        if (
            !(await this.ownerAccessChecker.canCreateFor(ctx, owner, [
                Permission.CreateCatalog,
                Permission.CreateCollection,
            ]))
        ) {
            throw new ForbiddenError();
        }
        await this.slugValidator.validateSlugs(ctx, input, CollectionTranslation, owner, slugOptions);
        const collection = await this.translatableSaver.create({
            ctx,
            input,
            entityType: Collection,
            translationType: CollectionTranslation,
            beforeSave: async coll => {
                await this.channelService.assignToCurrentChannel(coll, ctx);
                Object.assign(coll, owner);
                if (parent) {
                    this.assertParentOwner(coll, parent);
                    coll.parent = parent;
                }
                coll.position = await this.getNextPositionInParent(ctx, input.parentId || undefined);
                coll.filters = this.getCollectionFiltersFromInput(input);
                await this.assetService.updateFeaturedAsset(ctx, coll, input);
            },
        });
        await this.assetService.updateEntityAssets(ctx, collection, input);
        const collectionWithRelations = await this.customFieldRelationService.updateRelations(
            ctx,
            Collection,
            input,
            collection,
        );
        await this.triggerApplyFiltersJob(ctx, {
            collectionIds: [collection.id],
        });
        await this.eventBus.publish(new CollectionEvent(ctx, collectionWithRelations, 'created', input));
        return assertFound(this.findOne(ctx, collection.id));
    }

    async update(ctx: RequestContext, input: UpdateCollectionInput): Promise<Translated<Collection>> {
        // Ensure the entity belongs to the active channel before updating. The loaded entity also
        // provides the previously-stored (encrypted) filter values, needed to preserve `secret`
        // filter args that were not re-entered by the caller.
        const existing = await this.getReadableOrThrow(ctx, input.id, { relations: ['parent'] });
        await this.ownerAccessChecker.assertCanEdit(ctx, existing, [
            Permission.UpdateCatalog,
            Permission.UpdateCollection,
        ]);
        await this.slugValidator.validateSlugs(ctx, input, CollectionTranslation);
        // A new parent goes through the same checks as moveCollection, and moves the Collection in
        // the tree. Patching the parent column would skip both.
        const { parentId, ...inputWithoutParent } = input;
        const parentChanged = parentId != null && !idsAreEqual(parentId, existing.parent?.id);
        const collection = await this.translatableSaver.update({
            ctx,
            input: inputWithoutParent,
            entityType: Collection,
            translationType: CollectionTranslation,
            beforeSave: async coll => {
                if (input.filters) {
                    coll.filters = this.getCollectionFiltersFromInput(input, existing.filters);
                }
                await this.assetService.updateFeaturedAsset(ctx, coll, input);
                await this.assetService.updateEntityAssets(ctx, coll, input);
            },
        });
        await this.customFieldRelationService.updateRelations(ctx, Collection, input, collection);
        if (parentChanged) {
            // At the end of its new siblings
            const updated = await this.getReadableOrThrow(ctx, collection.id, { relations: ['parent'] });
            await this.moveInParent(ctx, updated, parentId, Number.MAX_SAFE_INTEGER);
        }
        if (input.filters || parentChanged) {
            await this.triggerApplyFiltersJob(ctx, {
                collectionIds: [collection.id],
                applyToChangedVariantsOnly: false,
            });
        } else {
            const affectedVariantIds = await this.getCollectionProductVariantIds(collection);
            await this.eventBus.publish(new CollectionModificationEvent(ctx, collection, affectedVariantIds));
        }
        await this.eventBus.publish(new CollectionEvent(ctx, collection, 'updated', input));
        return assertFound(this.findOne(ctx, collection.id));
    }

    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const collection = await this.getReadableOrThrow(ctx, id);
        await this.ownerAccessChecker.assertCanEdit(ctx, collection, [
            Permission.DeleteCatalog,
            Permission.DeleteCollection,
        ]);
        const deletedCollection = new Collection(collection);
        const descendants = await this.getAllDescendants(ctx, collection.id);
        for (const coll of [...descendants.reverse(), collection]) {
            const affectedVariantIds = await this.getCollectionProductVariantIds(coll, ctx);
            const deletedColl = new Collection(coll);
            // To avoid performance issues on huge collections, we first delete the links
            // between the product variants and the collection by chunks
            const chunkedDeleteIds = this.chunkArray(affectedVariantIds, 500);
            for (const chunkedDeleteId of chunkedDeleteIds) {
                await this.connection
                    .getRepository(ctx, Collection)
                    .createQueryBuilder()
                    .relation(Collection, 'productVariants')
                    .of(coll)
                    .remove(chunkedDeleteId);
            }
            await this.connection.getRepository(ctx, Collection).remove(coll);
            await this.eventBus.publish(
                new CollectionModificationEvent(ctx, deletedColl, affectedVariantIds),
            );
        }
        await this.eventBus.publish(new CollectionEvent(ctx, deletedCollection, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
        };
    }

    /**
     * @description
     * Moves a Collection by specifying the parent Collection ID, and an index representing the order amongst
     * its siblings.
     */
    async move(ctx: RequestContext, input: MoveCollectionInput): Promise<Translated<Collection>> {
        const target = await this.getReadableOrThrow(ctx, input.collectionId, { relations: ['parent'] });
        await this.ownerAccessChecker.assertCanEdit(ctx, target, [
            Permission.UpdateCatalog,
            Permission.UpdateCollection,
        ]);
        await this.moveInParent(ctx, target, input.parentId, input.index);
        await this.triggerApplyFiltersJob(ctx, {
            collectionIds: [target.id],
        });
        await this.eventBus.publish(new CollectionEvent(ctx, target, 'updated'));
        return assertFound(this.findOne(ctx, input.collectionId));
    }

    /**
     * @description
     * By default, whenever product data is updated (as determined by subscribing to the
     * {@link ProductEvent} and {@link ProductVariantEvent} events), the CollectionFilters are re-applied
     * to all Collections.
     *
     * In certain scenarios, such as when a large number of products are updated at once due to
     * bulk data import, this can be inefficient. In such cases, you can disable this behaviour
     * for the duration of the import process by calling this method with `false`, and then
     * re-enable it by calling with `true`.
     *
     * Afterward, you can call the `triggerApplyFiltersJob` method to manually re-apply the filters.
     *
     * @since 3.1.3
     */
    setApplyAllFiltersOnProductUpdates(applyAllFiltersOnProductUpdates: boolean) {
        this.applyAllFiltersOnProductUpdates = applyAllFiltersOnProductUpdates;
    }

    /**
     * @description
     * Triggers the creation of an `apply-collection-filters` job which will cause the contents
     * of the specified collections to be re-evaluated against their filters.
     *
     * If no `collectionIds` option is passed, then all collections will be re-evaluated.
     *
     * If called from within a transaction, the job is not enqueued until that transaction has
     * committed. The returned promise therefore resolves before the job exists, and the job is
     * never enqueued at all if the transaction rolls back. Since the enqueue then happens after
     * the caller has returned, a failure to enqueue cannot be reported back to the caller. It is
     * logged with the ids of the affected collections instead.
     *
     * @since 3.1.3
     */
    async triggerApplyFiltersJob(
        ctx: RequestContext,
        options?: { collectionIds?: ID[]; applyToChangedVariantsOnly?: boolean },
    ) {
        const queryRunner: QueryRunner | undefined = (ctx as any)[TRANSACTION_MANAGER_KEY]?.queryRunner;
        if (!queryRunner?.isTransactionActive) {
            await this.addApplyFiltersJob(ctx, options);
            return;
        }
        // The job reads the Collections on its own connection, so it cannot see rows written by a
        // transaction which has not committed yet. Enqueueing the job here would let it start,
        // find nothing and skip the work, leaving the collection permanently empty. Awaiting the
        // commit here instead would deadlock, because the commit only happens once the caller has
        // returned, so the job is enqueued from the commit callback.
        void this.transactionSubscriber
            .awaitCommit(queryRunner)
            .then(() => {
                // The query runner is released on commit, so the job must not hold a reference to it.
                const committedCtx = ctx.copy();
                delete (committedCtx as any)[TRANSACTION_MANAGER_KEY];
                return this.addApplyFiltersJob(committedCtx, options);
            })
            .catch((err: unknown) => {
                if (err instanceof TransactionSubscriberError) {
                    // The transaction rolled back, so there are no changes to apply filters to.
                    return;
                }
                // The caller has already returned by this point, so the failure cannot be reported
                // to it. The filters for these collections will not be applied until something
                // triggers the job again, so the ids are logged to make that recoverable by hand.
                const target = options?.collectionIds?.length
                    ? `collections ${options.collectionIds.join(', ')}`
                    : 'all collections';
                const message = err instanceof Error ? err.message : String(err);
                Logger.error(`Could not enqueue the apply-collection-filters job for ${target}: ${message}`);
            });
    }

    private async addApplyFiltersJob(
        ctx: RequestContext,
        options?: { collectionIds?: ID[]; applyToChangedVariantsOnly?: boolean },
    ) {
        await this.applyFiltersQueue.add(
            {
                ctx: { languageCode: ctx.languageCode },
                applyToChangedVariantsOnly: options?.applyToChangedVariantsOnly,
                collectionIds: options?.collectionIds ?? [],
            },
            { ctx },
        );
    }

    /**
     * The context in which the filters of a Store's Collection are applied: that Store's.
     */
    private async createStoreContext(globalCtx: RequestContext, storeId: ID): Promise<RequestContext> {
        return this.requestContextService.forStore(globalCtx, storeId);
    }

    private getCollectionFiltersFromInput(
        input: CreateCollectionInput | UpdateCollectionInput | PreviewCollectionVariantsInput,
        previous: ConfigurableOperation[] = [],
        forExecution = false,
    ): ConfigurableOperation[] {
        if (!input.filters) {
            return [];
        }
        // A preview runs the filters immediately and never persists them, so it must not go through
        // the secret encryption/preservation machinery (which would reject a resubmitted placeholder).
        return forExecution
            ? input.filters.map(filterInput =>
                  this.configArgService.parseInputForExecution('CollectionFilter', filterInput),
              )
            : this.configArgService.parseInputList('CollectionFilter', input.filters, previous);
    }

    private chunkArray = <T>(array: T[], chunkSize: number): T[][] => {
        const results = [];
        for (let i = 0; i < array.length; i += chunkSize) {
            results.push(array.slice(i, i + chunkSize));
        }

        return results;
    };

    /**
     * Applies the CollectionFilters and returns the IDs of ProductVariants that need to be added or removed.
     */
    private async applyCollectionFiltersInternal(
        collection: Collection,
        applyToChangedVariantsOnly = true,
    ): Promise<ID[]> {
        const masterConnection = this.connection.rawConnection.createQueryRunner('master').connection;
        const ancestorFilters = await this.getAncestorFilters(collection);
        const filters = [...ancestorFilters, ...(collection.filters || [])];

        const { collectionFilters } = this.configService.catalogOptions;

        // Create a basic query to retrieve the IDs of product variants that match the collection filters
        let filteredQb = masterConnection
            .getRepository(ProductVariant)
            .createQueryBuilder('productVariant')
            .select('productVariant.id', 'id')
            // Guards against duplicate ids from any filter that joins a to-many relation.
            .distinct(true)
            .setFindOptions({ loadEagerRelations: false });

        // If there are no filters, we need to ensure that the query returns no results
        if (filters.length === 0) {
            filteredQb.andWhere('1 = 0');
        }

        //  Applies the CollectionFilters and returns an array of ProductVariant entities which match
        for (const filterType of collectionFilters) {
            const filtersOfType = filters.filter(f => f.code === filterType.code);
            if (filtersOfType.length) {
                for (const collectionFilter of filtersOfType) {
                    filteredQb = filterType.apply(filteredQb, collectionFilter.args);
                }
            }
        }

        // Subquery for existing variants in the collection
        const existingVariantsQb = masterConnection
            .getRepository(ProductVariant)
            .createQueryBuilder('variant')
            .select('variant.id', 'id')
            .setFindOptions({ loadEagerRelations: false })
            .innerJoin('variant.collections', 'collection', 'collection.id = :id', { id: collection.id });

        // Using CTE to find variants to add
        const addQb = masterConnection
            .createQueryBuilder()
            .addCommonTableExpression(filteredQb, '_filtered_variants')
            .addCommonTableExpression(existingVariantsQb, '_existing_variants')
            .select('filtered_variants.id')
            .from('_filtered_variants', 'filtered_variants')
            .leftJoin(
                '_existing_variants',
                'existing_variants',
                'filtered_variants.id = existing_variants.id',
            )
            .where('existing_variants.id IS NULL');

        // Using CTE to find the variants to be deleted
        const removeQb = masterConnection
            .createQueryBuilder()
            .addCommonTableExpression(filteredQb, '_filtered_variants')
            .addCommonTableExpression(existingVariantsQb, '_existing_variants')
            .select('existing_variants.id')
            .from('_existing_variants', 'existing_variants')
            .leftJoin(
                '_filtered_variants',
                'filtered_variants',
                'existing_variants.id = filtered_variants.id',
            )
            .where('filtered_variants.id IS NULL')
            .setParameters({ id: collection.id });

        const [toAddIds, toRemoveIds] = await Promise.all([
            addQb.getRawMany().then(results => results.map(result => result.id)),
            removeQb.getRawMany().then(results => results.map(result => result.id)),
        ]);

        const junction = this.getProductVariantJunction();

        // A failure here must not be swallowed: the caller treats the returned ids as variants
        // whose membership has been written, and goes on to reindex them and publish events for
        // them. Reporting success for a write which did not happen leaves the Collection contents
        // permanently out of sync with the search index and the storefront.
        const writeMembership = async (transactionalEntityManager: EntityManager) => {
            const chunkedDeleteIds = this.chunkArray(toRemoveIds, 5000);
            const chunkedAddIds = this.chunkArray(toAddIds, 5000);
            await Promise.all([
                // Delete variants that should no longer be in the collection
                ...chunkedDeleteIds.map(chunk =>
                    transactionalEntityManager
                        .createQueryBuilder()
                        .relation(Collection, 'productVariants')
                        .of(collection)
                        .remove(chunk),
                ),
                // Add the variants that should be in the collection. `toAddIds` was computed from a
                // snapshot taken before this transaction, so a concurrent run of this method for
                // the same Collection may have inserted some of these rows in the meantime. Rows
                // which are already there are ignored rather than failing on a duplicate key.
                ...chunkedAddIds.map(chunk =>
                    this.ignoreExistingRows(
                        transactionalEntityManager
                            .createQueryBuilder()
                            .insert()
                            // The junction table has no entity metadata, so without an explicit
                            // column list a multi-row insert would fall back on the physical column
                            // order of the table.
                            .into(junction.tableName, [
                                junction.collectionIdColumn,
                                junction.productVariantIdColumn,
                            ])
                            .values(
                                chunk.map(id => ({
                                    [junction.collectionIdColumn]: collection.id,
                                    [junction.productVariantIdColumn]: id,
                                })),
                            ),
                        junction,
                    ).execute(),
                ),
            ]);
        };
        await this.connection.withRawTransaction(writeMembership);

        if (applyToChangedVariantsOnly) {
            return [...toAddIds, ...toRemoveIds];
        }

        return [
            ...(await existingVariantsQb.getRawMany().then(results => results.map(result => result.id))),
            ...toRemoveIds,
        ];
    }

    /**
     * Returns the table and column names of the junction table which holds the
     * Collection <-> ProductVariant relation.
     */
    private getProductVariantJunction(): CollectionProductVariantJunction {
        if (!this.productVariantJunction) {
            const junction = this.connection.rawConnection
                .getMetadata(Collection)
                .findRelationWithPropertyPath('productVariants')?.junctionEntityMetadata;
            if (!junction) {
                throw new InternalServerError(
                    'Could not resolve the junction table of the Collection.productVariants relation',
                );
            }
            this.productVariantJunction = {
                tableName: junction.tableName,
                collectionIdColumn: junction.ownerColumns[0].databaseName,
                productVariantIdColumn: junction.inverseColumns[0].databaseName,
            };
        }
        return this.productVariantJunction;
    }

    /**
     * Makes an insert into the Collection <-> ProductVariant junction table tolerant of rows which
     * are already there.
     *
     * The clause is chosen from the driver's `supportedUpsertTypes` rather than from its name, so
     * that any driver which supports one of these forms gets it:
     *
     * - `on-conflict-do-update` (postgres, cockroach, the sqlite family): `ON CONFLICT DO NOTHING`.
     * - `on-duplicate-key-update` (mysql, mariadb): a no-op `ON DUPLICATE KEY UPDATE`. TypeORM's
     *   `orIgnore()` compiles to `INSERT IGNORE` there, which also downgrades unrelated errors such
     *   as foreign key violations to warnings, so only duplicates are tolerated here instead.
     * - anything else (mssql, oracle, sap, spanner): the insert is left alone. TypeORM would
     *   compile a conflict clause on those drivers to `MERGE INTO`, which needs the target table's
     *   entity metadata — the junction table has none — so the plain insert used before this change
     *   is kept.
     */
    private ignoreExistingRows(
        qb: InsertQueryBuilder<ObjectLiteral>,
        junction: CollectionProductVariantJunction,
    ): InsertQueryBuilder<ObjectLiteral> {
        const supportedUpsertTypes = this.connection.rawConnection.driver.supportedUpsertTypes;
        if (supportedUpsertTypes.includes('on-conflict-do-update')) {
            return qb.orIgnore();
        }
        if (supportedUpsertTypes.includes('on-duplicate-key-update')) {
            return qb.orUpdate([junction.collectionIdColumn]);
        }
        return qb;
    }

    /**
     * Gets all filters of ancestor Collections while respecting the `inheritFilters` setting of each.
     * As soon as `inheritFilters === false` is encountered, the collected filters are returned.
     */
    private async getAncestorFilters(collection: Collection): Promise<ConfigurableOperation[]> {
        const ancestorFilters: ConfigurableOperation[] = [];
        if (collection.inheritFilters) {
            const ancestors = await this.getAncestors(collection.id);
            for (const ancestor of ancestors) {
                ancestorFilters.push(...ancestor.filters);
                if (ancestor.inheritFilters === false) {
                    return ancestorFilters;
                }
            }
        }
        return ancestorFilters;
    }

    /**
     * Returns the IDs of the Collection's ProductVariants.
     */
    async getCollectionProductVariantIds(collection: Collection, ctx?: RequestContext): Promise<ID[]> {
        if (collection.productVariants) {
            return collection.productVariants.map(v => v.id);
        } else {
            const productVariants = await this.connection
                .getRepository(ctx, ProductVariant)
                .createQueryBuilder('variant')
                .select('variant.id', 'id')
                .innerJoin('variant.collections', 'collection', 'collection.id = :id', { id: collection.id })
                .getRawMany();

            return productVariants.map(v => v.id);
        }
    }

    /**
     * Returns the next position value in the given parent collection.
     */
    private async getNextPositionInParent(ctx: RequestContext, maybeParentId?: ID): Promise<number> {
        const parentId = maybeParentId || (await this.getRootCollection(ctx)).id;
        const result = await this.connection
            .getRepository(ctx, Collection)
            .createQueryBuilder('collection')
            .leftJoin('collection.parent', 'parent')
            .select('MAX(collection.position)', 'index')
            .where('parent.id = :id', { id: parentId })
            .getRawOne();
        const index = result.index;
        return (typeof index === 'number' ? index : 0) + 1;
    }

    private async getParentCollection(
        ctx: RequestContext,
        parentId?: ID | null,
    ): Promise<Collection | undefined> {
        if (parentId) {
            return findInCatalogOfRead(ctx, this.connection, Collection, [parentId]).then(
                ([result]) => result,
            );
        } else {
            return this.getRootCollection(ctx);
        }
    }

    /**
     * Moves the target, with its `parent` loaded, to the given index among the children of the
     * given parent. The parent must be readable in the context and allowed by the owner rule.
     *
     * The siblings include Collections which the context may not edit, such as those of other
     * Stores under a global parent. Only the siblings which the context may edit are saved, so the
     * others keep their positions, and two siblings may then share a position.
     */
    private async moveInParent(ctx: RequestContext, target: Collection, parentId: ID, index: number) {
        const descendants = await this.getAllDescendants(ctx, target.id);
        if (idsAreEqual(parentId, target.id) || descendants.some(cat => idsAreEqual(parentId, cat.id))) {
            throw new IllegalOperationError('error.cannot-move-collection-into-self');
        }

        const siblings = await this.connection
            .getRepository(ctx, Collection)
            .createQueryBuilder('collection')
            .leftJoin('collection.parent', 'parent')
            .where('parent.id = :id', { id: parentId })
            .getMany();

        if (!idsAreEqual(target.parent.id, parentId)) {
            const newParent = await this.getParentCollection(ctx, parentId);
            if (!newParent) {
                throw new EntityNotFoundError('Collection', parentId);
            }
            this.assertParentOwner(target, newParent);
            target.parent = new Collection({ id: parentId });
        }
        const reordered = moveToIndex(index, target, siblings);
        const permissions = [Permission.UpdateCatalog, Permission.UpdateCollection];
        const editable = await Promise.all(
            reordered.map(async sibling =>
                idsAreEqual(sibling.id, target.id)
                    ? true
                    : this.ownerAccessChecker.canEdit(ctx, sibling, permissions),
            ),
        );
        await this.connection.getRepository(ctx, Collection).save(reordered.filter((_, i) => editable[i]));
    }

    /**
     * A Collection in the catalog the context reads. As for Products, the Store's listing decides
     * where a Collection is used, and its owner only who may edit it.
     */
    private async getReadableOrThrow(
        ctx: RequestContext,
        id: ID,
        options: VendureFindOneOptions<Collection> = {},
    ): Promise<Collection> {
        const [collection] = await findInCatalogOfRead(ctx, this.connection, Collection, [id], options);
        if (!collection) {
            throw new EntityNotFoundError('Collection', id);
        }
        return collection;
    }

    /**
     * A Collection can sit under the root, under a global Collection, or under a Collection with
     * the same owner. So a Store's own Collections can join the shared tree, but a global
     * Collection cannot sit under a Store's Collection, where other Stores would not see it.
     */
    private assertParentOwner(collection: Collection, parent: Collection) {
        if (!parent.isRoot && !isOwnedBySameOwnerOrGlobal(parent, collection)) {
            throw new UserInputError('error.collection-parent-owner-mismatch');
        }
    }

    private async getRootCollection(ctx: RequestContext): Promise<Collection> {
        const cachedRoot = this.rootCollection;

        if (cachedRoot) {
            return cachedRoot;
        }

        // A single root Collection is shared by every Store, so it must not be looked up (or
        // created) in the Store of the current request.
        const existingRoot = await this.connection
            .getRepository(ctx, Collection)
            .createQueryBuilder('collection')
            .leftJoinAndSelect('collection.translations', 'translation')
            .where('collection.isRoot = :isRoot', { isRoot: true })
            // Stray roots created before #5584 may exist too. The original root is the oldest, and
            // without an order the database may return either.
            .orderBy('collection.id', 'ASC')
            .getOne();

        if (existingRoot) {
            this.rootCollection = this.translator.translate(existingRoot, ctx);
            return this.rootCollection;
        }

        // We purposefully do not use the ctx in saving the new root Collection
        // so that even if the outer transaction fails, the root collection will still
        // get persisted.
        const rootTranslation = await this.connection.rawConnection.getRepository(CollectionTranslation).save(
            new CollectionTranslation({
                languageCode: this.configService.defaultLanguageCode,
                name: ROOT_COLLECTION_NAME,
                description: 'The root of the Collection tree.',
                slug: ROOT_COLLECTION_NAME,
            }),
        );

        const newRoot = await this.connection.rawConnection.getRepository(Collection).save(
            new Collection({
                isRoot: true,
                position: 0,
                translations: [rootTranslation],
                filters: [],
            }),
        );
        this.rootCollection = this.translator.translate(newRoot, ctx);
        return this.rootCollection;
    }

    /**
     * @description
     * Assigns Collections to the specified Channel
     */
    async assignCollectionsToChannel(
        ctx: RequestContext,
        input: AssignCollectionsToChannelInput,
    ): Promise<Array<Translated<Collection>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.UpdateCollection, Permission.UpdateCatalog],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        // TODO(v4-channels P11-2): goes with Channel. The Store of the target Channel has its id.
        const store = await this.connection.getEntityOrThrow(ctx, Store, input.channelId);
        return this.addCollectionsToStore(ctx, input.collectionIds, store);
    }

    /**
     * @description
     * Lists the Collections in the Store. A Collection which the Store lists without a row and
     * which was unlisted there is listed again. The Collections must be readable in the context;
     * those which are not are ignored. It checks no permission: the caller must have checked the
     * `UpdateCatalog` or `UpdateCollection` permission in the Store.
     *
     * @internal
     */
    async addCollectionsToStore(
        ctx: RequestContext,
        collectionIds: ID[],
        store: Store,
    ): Promise<Array<Translated<Collection>>> {
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const collectionsToAssign = await findInCatalogOfRead(
            ctx,
            this.connection,
            Collection,
            collectionIds,
            {
                relations: ['assets'],
            },
        );
        if (collectionsToAssign.length === 0) {
            return [];
        }
        await this.slugValidator.assertNoConflictsInStore(
            ctx,
            CollectionTranslation,
            collectionsToAssign.map(c => c.id),
            store.id,
        );

        const listingChanges = await this.channelAssignmentService.trackStoreListing(
            ctx,
            Collection,
            collectionsToAssign.map(c => c.id),
            store.id,
        );
        await Promise.all(
            collectionsToAssign.map(collection =>
                this.channelService.assignToChannels(ctx, Collection, collection.id, [store.id]),
            ),
        );
        // Assigning a Collection which was removed from a Store that lists it without a row lists it
        // there again (see ChannelAssignmentService.relistInStore).
        await this.channelAssignmentService.relistInStore(
            ctx,
            Collection,
            collectionsToAssign.map(c => c.id),
            store.id,
        );

        const assetIds: ID[] = unique(
            ([] as ID[]).concat(...collectionsToAssign.map(c => c.assets.map(a => a.assetId))),
        );
        // Covered by the caller's permission, as for the Assets of a Product. The row holds the
        // Assets' Store-scoped custom field values in the Store.
        // TODO(v4-channels P11-2): these rows go with the Channel tables.
        await this.assetService.assignToChannelUnchecked(ctx, { channelId: store.id, assetIds });
        const changeOf = await listingChanges();
        // Filters match the same variants in every Store, and each Store's reads keep only the ones
        // it sells, so the filters are not applied again. Search indexes record collections per
        // Store, so they still need to hear about the new one.
        for (const collection of collectionsToAssign) {
            const affectedVariantIds = await this.getCollectionProductVariantIds(collection, ctx);
            await this.eventBus.publish(new CollectionModificationEvent(ctx, collection, affectedVariantIds));
            await this.eventBus.publish(
                new CollectionStoreEvent(ctx, collection, store, changeOf(collection.id)),
            );
        }

        return findInCatalogOfRead(
            ctx,
            this.connection,
            Collection,
            collectionsToAssign.map(c => c.id),
        ).then(collections => collections.map(collection => this.translator.translate(collection, ctx)));
    }

    /**
     * @description
     * Remove Collections from the specified Channel
     */
    async removeCollectionsFromChannel(
        ctx: RequestContext,
        input: RemoveCollectionsFromChannelInput,
    ): Promise<Array<Translated<Collection>>> {
        const hasPermission = await this.roleService.userHasAnyPermissionsOn(
            ctx,
            { storeId: input.channelId },
            [Permission.DeleteCollection, Permission.DeleteCatalog],
        );
        if (!hasPermission) {
            throw new ForbiddenError();
        }
        const defaultChannel = await this.channelService.getDefaultChannel(ctx);
        if (idsAreEqual(input.channelId, defaultChannel.id)) {
            throw new UserInputError('error.items-cannot-be-removed-from-default-channel');
        }
        // TODO(v4-channels P11-2): goes with Channel. The Store of the target Channel has its id.
        const store = await this.connection.getEntityOrThrow(ctx, Store, input.channelId);
        return this.removeCollectionsFromStore(ctx, input.collectionIds, store);
    }

    /**
     * @description
     * Unlists the Collections in the Store. A Collection which the Store lists without a row, as
     * its owner Store or an `ALL` Store does, gets a row which unlists it. The Collections must be
     * readable in the context; those which are not are ignored. It checks no permission: the
     * caller must have checked the `DeleteCatalog` or `DeleteCollection` permission in the Store.
     *
     * @internal
     */
    async removeCollectionsFromStore(
        ctx: RequestContext,
        collectionIds: ID[],
        store: Store,
    ): Promise<Array<Translated<Collection>>> {
        // Source entities must be readable in the context (GHSA-422x-jq57-j238).
        const collectionsToRemove = await findInCatalogOfRead(
            ctx,
            this.connection,
            Collection,
            collectionIds,
        );

        const listingChanges = await this.channelAssignmentService.trackStoreListing(
            ctx,
            Collection,
            collectionsToRemove.map(c => c.id),
            store.id,
        );
        await Promise.all(
            collectionsToRemove.map(async collection => {
                const affectedVariantIds = await this.getCollectionProductVariantIds(collection);
                await this.channelService.removeFromChannels(ctx, Collection, collection.id, [store.id]);
                await this.eventBus.publish(
                    new CollectionModificationEvent(ctx, collection, affectedVariantIds),
                );
            }),
        );
        const changeOf = await listingChanges();
        for (const collection of collectionsToRemove) {
            await this.eventBus.publish(
                new CollectionStoreEvent(ctx, collection, store, changeOf(collection.id)),
            );
        }

        return findInCatalogOfRead(
            ctx,
            this.connection,
            Collection,
            collectionsToRemove.map(c => c.id),
        ).then(collections => collections.map(collection => this.translator.translate(collection, ctx)));
    }
}
