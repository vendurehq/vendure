import { Injectable } from '@nestjs/common';
import { Type } from '@vendure/common/lib/shared-types';
import { EntityMetadata, ObjectLiteral, Repository } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { UserInputError } from '../../common/error/errors';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { getStoreAssignmentOf } from '../../entity/channel-assignment/channel-assignment-registry';

import { SlugScope, SlugValidator } from './slug-validator/slug-validator';
import { SlugService } from './slug.service';

/**
 * @description
 * Parameters for entity slug generation
 */
export interface GenerateSlugFromInputParams {
    /**
     * The name of the entity (base entity, e.g., 'Product', 'Collection')
     */
    entityName: string;
    /**
     * The name of the field to check for uniqueness (e.g., 'slug', 'code')
     */
    fieldName: string;
    /**
     * The value to generate the slug from
     */
    inputValue: string;
    /**
     * Optional ID of the entity being updated
     */
    entityId?: string | number;
}

interface StoreScope {
    translationEntity: Type<any>;
    relation: string;
    scope: Exclude<SlugScope, 'global'>;
}

/**
 * @description
 * A service that handles slug generation for entities, ensuring uniqueness
 * and handling conflicts by appending numbers.
 *
 * @docsCategory services
 * @since 3.5.0
 */
@Injectable()
export class EntitySlugService {
    constructor(
        private slugService: SlugService,
        private connection: TransactionalConnection,
        private slugValidator: SlugValidator,
    ) {}

    /**
     * @description
     * Generates a slug from input value for an entity, ensuring uniqueness.
     * Automatically detects if the field exists on the base entity or its translation entity.
     *
     * A new entity, without an `entityId`, is checked as one owned by the context's default owner,
     * because the `slugForEntity` input names no parent. A Collection created in a global context
     * under a Store's Collection belongs to that Store, and is validated as such on creation, so
     * its saved slug can differ from this suggestion.
     *
     * @param ctx The request context
     * @param params Parameters for slug generation
     * @returns A unique slug string
     */
    async generateSlugFromInput(ctx: RequestContext, params: GenerateSlugFromInputParams): Promise<string> {
        const { entityName, fieldName, inputValue, entityId } = params;

        // Short-circuit for empty inputValue
        const baseSlug = await this.slugService.generate(ctx, {
            value: inputValue,
            entityName,
            fieldName,
        });

        if (!baseSlug) {
            return baseSlug;
        }

        const {
            entityMetadata,
            resolvedColumnName,
            isTranslationEntity,
            ownerRelationColumnName,
            ownerRelationPropertyName,
            ownerIsStoreAssigned,
        } = this.findEntityWithField(entityName, fieldName);

        // Translated slugs of store-aware entities (Product, Collection) are unique per
        // Store, so the suggestion must use the same scope as the SlugValidator.
        let storeScope: StoreScope | undefined;
        // The SlugValidator scopes through the `base` relation, which every core translation uses.
        if (isTranslationEntity && ownerIsStoreAssigned && ownerRelationPropertyName === 'base') {
            const scope = await this.slugValidator.getScope(ctx, entityMetadata.target as any, entityId);
            if (scope !== 'global') {
                storeScope = {
                    translationEntity: entityMetadata.target as any,
                    relation: ownerRelationPropertyName,
                    scope,
                };
            }
        }

        const repository = this.connection.getRepository(ctx, entityMetadata.target);
        let slug = baseSlug;
        let counter = 1;

        const exclusionConfig =
            isTranslationEntity && entityId && ownerRelationColumnName
                ? { columnName: ownerRelationColumnName, value: entityId }
                : entityId
                  ? { columnName: 'id', value: entityId }
                  : undefined;

        while (
            await this.fieldValueExists(
                ctx,
                repository,
                resolvedColumnName,
                slug,
                exclusionConfig,
                storeScope,
            )
        ) {
            slug = `${baseSlug}-${counter}`;
            counter++;
        }

        return slug;
    }

    /**
     * @description
     * Finds the entity metadata for the given entity name and field name.
     * If the field doesn't exist on the base entity, it checks the translation entity.
     *
     * @param entityName The base entity name
     * @param fieldName The field name to find
     * @returns Object containing entityMetadata, actualEntityName, resolvedColumnName, and isTranslationEntity
     */
    private findEntityWithField(
        entityName: string,
        fieldName: string,
    ): {
        entityMetadata: EntityMetadata;
        actualEntityName: string;
        resolvedColumnName: string;
        isTranslationEntity: boolean;
        ownerRelationColumnName?: string;
        ownerRelationPropertyName?: string;
        ownerIsStoreAssigned?: boolean;
    } {
        // First, try to find the base entity
        const entityMetadata = this.connection.rawConnection.entityMetadatas.find(
            metadata => metadata.name === entityName,
        );

        if (!entityMetadata) {
            throw new UserInputError(`error.entity-not-found`, {
                entityName,
            });
        }

        // Check if the field exists on the base entity
        const baseEntityColumn = entityMetadata.columns.find(col => col.propertyName === fieldName);

        if (baseEntityColumn) {
            return {
                entityMetadata,
                actualEntityName: entityName,
                resolvedColumnName: baseEntityColumn.databaseName,
                isTranslationEntity: false,
            };
        }

        // If field doesn't exist on base entity, try to find the translation entity through relations
        const translationRelation = entityMetadata.relations.find(r => r.propertyName === 'translations');

        if (!translationRelation) {
            throw new UserInputError(`error.entity-has-no-field`, {
                entityName,
                fieldName,
            });
        }

        // Get the translation entity metadata from the relation
        const translationMetadata = this.connection.rawConnection.getMetadata(translationRelation.type);

        if (!translationMetadata) {
            throw new UserInputError(`error.entity-has-no-field`, {
                entityName,
                fieldName,
            });
        }

        const translationColumn = translationMetadata.columns.find(col => col.propertyName === fieldName);

        if (translationColumn) {
            // Find the owner relation column (e.g., 'baseId', 'productId', etc.)
            const ownerRelation = translationMetadata.relations.find(r => r.type === entityMetadata.target);
            const ownerColumnName = ownerRelation?.joinColumns?.[0]?.databaseName || 'baseId';

            return {
                entityMetadata: translationMetadata,
                actualEntityName: translationMetadata.name,
                resolvedColumnName: translationColumn.databaseName,
                isTranslationEntity: true,
                ownerRelationColumnName: ownerColumnName,
                ownerRelationPropertyName: ownerRelation?.propertyName,
                ownerIsStoreAssigned: !!getStoreAssignmentOf(entityMetadata.target as Type<any>),
            };
        }

        throw new UserInputError(`error.entity-has-no-field`, {
            entityName,
            fieldName,
        });
    }

    private async fieldValueExists(
        ctx: RequestContext,
        repository: Repository<ObjectLiteral>,
        resolvedColumnName: string,
        value: string,
        exclusionConfig?: { columnName: string; value: string | number },
        storeScope?: StoreScope,
    ): Promise<boolean> {
        const qb = repository
            .createQueryBuilder('entity')
            .where(`entity.${resolvedColumnName} = :value`, { value });

        if (exclusionConfig) {
            qb.andWhere(`entity.${exclusionConfig.columnName} != :excludeValue`, {
                excludeValue: exclusionConfig.value,
            });
        }

        if (!storeScope) {
            return (await qb.getCount()) > 0;
        }
        qb.innerJoin(`entity.${storeScope.relation}`, 'base');
        await this.slugValidator.restrictToScope(ctx, qb, storeScope.translationEntity, storeScope.scope);
        return (await qb.getCount()) > 0;
    }
}
