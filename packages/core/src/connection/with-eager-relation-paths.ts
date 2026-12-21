import { EntityMetadata } from 'typeorm';

export function withEagerRelationPaths(metadata: EntityMetadata, relationPaths: string[]): string[] {
    const paths = new Set<string>();
    const addEagerRelations = (entity: EntityMetadata, prefix: string) => {
        for (const relation of entity.eagerRelations) {
            const path = prefix + relation.propertyPath;
            if (!paths.has(path)) {
                paths.add(path);
                addEagerRelations(relation.inverseEntityMetadata, `${path}.`);
            }
        }
    };
    addEagerRelations(metadata, '');
    // TypeORM 1.x passes `loadEagerRelations: false` on to nested relation loads, so this function
    // names the eager relations of every entity on a path.
    for (const path of relationPaths) {
        paths.add(path);
        let entity = metadata;
        let prefix = '';
        let propertyPath = '';
        for (const segment of path.split('.')) {
            propertyPath = propertyPath ? `${propertyPath}.${segment}` : segment;
            const relation = entity.findRelationWithPropertyPath(propertyPath);
            if (relation) {
                prefix += `${propertyPath}.`;
                entity = relation.inverseEntityMetadata;
                propertyPath = '';
                addEagerRelations(entity, prefix);
            }
        }
    }
    return [...paths];
}
