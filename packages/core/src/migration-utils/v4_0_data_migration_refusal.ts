/**
 * @description
 * Thrown by a startup check of the v4 data migrations when a data migration has not run. Any
 * other error from a check is a failure of the check itself, not a refusal.
 *
 * @docsCategory migration
 * @docsPage checkV4DataMigrations
 * @since 4.0.0
 */
export class V4DataMigrationRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'V4DataMigrationRefusal';
    }
}
