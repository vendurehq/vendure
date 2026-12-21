import { Permission } from '@vendure/common/lib/generated-types';
import { SUPER_ADMIN_USER_PASSWORD } from '@vendure/common/lib/shared-constants';

import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { ConfigService } from '../../../config/config.service';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
} from '../../../config/store-readiness/store-readiness-check';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { NativeAuthenticationMethod } from '../../../entity/authentication-method/native-authentication-method.entity';
import { PasswordCipher } from '../password-cipher/password-cipher';

import { finding } from './store-readiness-types';

/**
 * The superadmin no longer has the default password. It is a warning, not an error, so a local store
 * that keeps the defaults can still be ready. Whether the superadmin can be signed in to with the
 * default password is only for a superadmin to know, not for an administrator of one store.
 */
export class SuperadminCredentialsCheck implements StoreReadinessCheck {
    readonly name = 'superadmin-credentials';
    private connection: TransactionalConnection;
    private configService: ConfigService;
    private passwordCipher: PasswordCipher;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.configService = injector.get(ConfigService);
        this.passwordCipher = injector.get(PasswordCipher);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (input.store || !ctx.userHasPermissions([Permission.SuperAdmin])) {
            return [];
        }
        const { identifier } = this.configService.authOptions.superadminCredentials;
        const method = await this.connection
            .getRepository(ctx, NativeAuthenticationMethod)
            .createQueryBuilder('method')
            .addSelect('method.passwordHash')
            .innerJoin('method.user', 'user')
            .where('user.identifier = :identifier', { identifier })
            .andWhere('user.deletedAt IS NULL')
            .getOne();
        if (!method?.passwordHash) {
            return [];
        }
        const isDefault = await this.passwordCipher.check(SUPER_ADMIN_USER_PASSWORD, method.passwordHash);
        if (!isDefault) {
            return [];
        }
        return [
            finding(ctx, {
                code: 'store.auth.default-superadmin-password',
                severity: StoreReadinessSeverity.WARNING,
                messageKey: 'default-superadmin-password',
                variables: { identifier },
            }),
        ];
    }
}
