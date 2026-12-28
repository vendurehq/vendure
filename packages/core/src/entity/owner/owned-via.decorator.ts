import { Type } from '@vendure/common/lib/shared-types';

import { registerOwnedVia } from '../scoped-entity-registry';

/**
 * @description
 * Declares that an entity has no owner columns of its own and belongs to the owner of a parent
 * {@link Owned} entity, through a many-to-one relation. A ProductVariant follows its Product, and a
 * ProductOption its ProductOptionGroup. The relation's foreign key is `<relation>Id`.
 *
 * A Seller context reads such an entity where it reads the parent, and the Store catalog rules
 * take the parent's owner as its owner.
 *
 * ```ts
 * \@OwnedVia(() => Brand, 'brand')
 * \@Entity()
 * export class BrandLogo extends VendureEntity {
 *     \@ManyToOne(() => Brand) brand: Brand;
 *     \@EntityId() brandId: ID;
 * }
 * ```
 *
 * @docsCategory entities
 * @docsPage OwnedVia
 * @since 4.0.0
 */
export function OwnedVia(entity: () => Type<any>, relation: string) {
    return (target: Type<any>) => {
        registerOwnedVia(target, { entity, relation });
    };
}
