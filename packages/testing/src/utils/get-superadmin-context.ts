import { INestApplicationContext } from '@nestjs/common';
import {
    ConfigService,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
    User,
} from '@vendure/core';

/**
 * @description
 * Creates a global {@link RequestContext} with the activeUser set as the superadmin user.
 * With a single Store, the context also carries that Store, its default Market and its default
 * SalesChannel. Useful for populating data.
 *
 * @docsCategory testing
 */
export async function getSuperadminContext(app: INestApplicationContext): Promise<RequestContext> {
    const connection = app.get(TransactionalConnection);
    const configService = app.get(ConfigService);
    const { superadminCredentials } = configService.authOptions;
    const superAdminUser = await connection.rawConnection
        .getRepository(User)
        .findOneOrFail({ where: { identifier: superadminCredentials.identifier } });
    return app.get(RequestContextService).create({
        apiType: 'admin',
        user: superAdminUser,
        isGlobal: true,
    });
}
