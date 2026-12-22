import { INestApplicationContext } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { User } from '../../entity';
import { RequestContextService } from '../../service/helpers/request-context/request-context.service';

/**
 * Finds the SuperAdmin user named by `authOptions.superadminCredentials`.
 */
export function findSuperAdminUser(
    connection: TransactionalConnection,
    configService: ConfigService,
    ctx?: RequestContext,
): Promise<User | null> {
    return connection.getRepository(ctx, User).findOne({
        where: { identifier: configService.authOptions.superadminCredentials.identifier },
    });
}

/**
 * Creates a RequestContext for the only Store as the SuperAdmin. Throws when the SuperAdmin
 * user does not exist, before anything is written.
 *
 * With several Stores, the context has the Store that `scope` names, or none. With a `ctx`, it works in
 * the transaction of that `ctx`.
 */
export async function createSuperAdminContext(
    app: INestApplicationContext,
    scope: { ctx?: RequestContext; store?: ID } = {},
): Promise<RequestContext> {
    const configService = app.get(ConfigService);
    const superAdminUser = await findSuperAdminUser(
        app.get(TransactionalConnection),
        configService,
        scope.ctx,
    );
    if (!superAdminUser) {
        throw new Error(
            `There is no SuperAdmin user "${configService.authOptions.superadminCredentials.identifier}". ` +
                'Seeding runs as the SuperAdmin, which Vendure creates on its first start.',
        );
    }
    // Without a Store named, the context has the only Store, and its language
    return app.get(RequestContextService).create({
        user: superAdminUser,
        apiType: 'admin',
        // A context with a Store stays global too, so that it can write countries and zones, which
        // belong to no Store.
        isGlobal: true,
        ...scope,
    });
}
