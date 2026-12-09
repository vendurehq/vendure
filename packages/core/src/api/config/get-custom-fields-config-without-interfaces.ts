import { GraphQLSchema, isInterfaceType } from 'graphql';

import { CustomFieldConfig, CustomFields } from '../../config/custom-field/custom-field-types';

/**
 * @description
 * GraphQL types which show an entity under another name, and so get its custom fields: a
 * `ProductVariantPrice` of the Admin API is a base price, which is a {@link PriceListEntry}.
 */
export const GRAPHQL_VIEWS_OF_ENTITIES: Record<string, string[]> = {
    PriceListEntry: ['ProductVariantPrice'],
};

/**
 * @description
 * The entity whose custom fields the GraphQL type, or the GraphQL view type, has.
 */
export function getEntityNameOfGraphQlType(typeName: string): string {
    const entry = Object.entries(GRAPHQL_VIEWS_OF_ENTITIES).find(([, views]) => views.includes(typeName));
    return entry ? entry[0] : typeName;
}

/**
 * @description
 * Because the "Region" entity is an interface, it cannot be extended directly, so we need to
 * replace it if found in the custom field config with its concrete implementations.
 *
 * Same goes for the "StockMovement" entity. A GraphQL view of an entity (see
 * {@link GRAPHQL_VIEWS_OF_ENTITIES}) gets the custom fields of the entity.
 */
export function getCustomFieldsConfigWithoutInterfaces(
    customFieldConfig: CustomFields,
    schema: GraphQLSchema,
): Array<[entityName: string, config: CustomFieldConfig[]]> {
    const entries = Object.entries(customFieldConfig);
    const interfaceEntities = ['Region', 'StockMovement'];
    for (const entityName of interfaceEntities) {
        const index = entries.findIndex(([name]) => name === entityName);
        if (index !== -1) {
            // An interface type such as Region or StockMovement cannot directly be extended.
            // Instead, we will use the concrete types that implement it.
            const interfaceType = schema.getType(entityName);
            if (isInterfaceType(interfaceType)) {
                const implementations = schema.getImplementations(interfaceType);
                // Remove the interface from the list of entities to which custom fields can be added
                entries.splice(index, 1);

                for (const implementation of implementations.objects) {
                    entries.push([implementation.name, customFieldConfig[entityName] ?? []]);
                }
            }
        }
    }
    for (const [entityName, views] of Object.entries(GRAPHQL_VIEWS_OF_ENTITIES)) {
        for (const view of views) {
            // A view has no custom fields of its own: a key with its name is refused at startup
            const own = entries.findIndex(([name]) => name === view);
            if (own !== -1) {
                entries.splice(own, 1);
            }
            if (schema.getType(view)) {
                entries.push([view, customFieldConfig[entityName as keyof CustomFields] ?? []]);
            }
        }
    }
    return entries;
}
