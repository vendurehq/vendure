import { Injectable } from '@nestjs/common';
import {
    CustomerImpersonationCode as CustomerImpersonationCodeResult,
    CustomerImpersonationSessionListOptions,
    Permission,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import crypto from 'crypto';
import ms, { type StringValue } from 'ms';
import { IsNull, Not } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError } from '../../common/error/errors';
import { CustomerHasNoUserError } from '../../common/error/generated-graphql-admin-errors';
import { InvalidImpersonationCodeError } from '../../common/error/generated-graphql-shop-errors';
import { Instrument } from '../../common/instrument-decorator';
import { idsAreEqual } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { getActivePoolId } from '../../connection/scope/pool-scope';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Administrator } from '../../entity/administrator/administrator.entity';
import { CustomerImpersonationCode } from '../../entity/customer-impersonation-code/customer-impersonation-code.entity';
import { Customer } from '../../entity/customer/customer.entity';
import { AuthenticatedSession } from '../../entity/session/authenticated-session.entity';
import { EventBus } from '../../event-bus/event-bus';
import { CustomerImpersonationEvent } from '../../event-bus/events/customer-impersonation-event';
import { restrictToVisibleCustomers } from '../helpers/customer-store-link/customer-visibility';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';

import { AdministratorService } from './administrator.service';
import { CustomerService } from './customer.service';
import { SessionService } from './session.service';

/** The time for which a one-time code can be exchanged. */
const CODE_DURATION_MS = 60_000;

/**
 * @description
 * A session in which an Administrator is logged in to the storefront as a Customer.
 *
 * @docsCategory services
 * @docsPage CustomerImpersonationService
 * @since 4.0.0
 */
export interface CustomerImpersonationSession {
    id: ID;
    createdAt: Date;
    updatedAt: Date;
    expiresAt: Date;
    customer: Customer;
    administrator: Administrator;
}

/**
 * @description
 * Contains the methods with which an Administrator logs in to the storefront as a Customer
 * ("impersonation"), and lists and ends those sessions. See {@link CustomerImpersonationOptions}.
 *
 * @docsCategory services
 * @docsPage CustomerImpersonationService
 * @docsWeight 0
 * @since 4.0.0
 */
@Injectable()
@Instrument()
export class CustomerImpersonationService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private customerService: CustomerService,
        private administratorService: AdministratorService,
        private sessionService: SessionService,
        private listQueryBuilder: ListQueryBuilder,
        private eventBus: EventBus,
    ) {}

    /**
     * @description
     * Creates a one-time code with which the storefront logs in as the Customer. The code is valid
     * for 60 seconds. Only its hash is stored.
     *
     * The code, and the session which it starts, are bound to the Store of the context. Only an
     * administrator with the global `ImpersonateCustomer` permission, in a global context, creates
     * a code which is valid in every Store of the Customer's pool.
     *
     * Throws a `ForbiddenError` if the context has no Administrator, if the Customer's User is
     * also an Administrator, or if the {@link CustomerImpersonationStrategy} refuses.
     */
    async createCode(
        ctx: RequestContext,
        customerId: ID,
    ): Promise<CustomerImpersonationCodeResult | CustomerHasNoUserError> {
        const customer = await this.customerService.findOne(ctx, customerId, ['user']);
        if (!customer) {
            throw new EntityNotFoundError('Customer', customerId);
        }
        if (!customer.user) {
            return new CustomerHasNoUserError();
        }
        const administrator = await this.administratorService.resolveActorAdministrator(ctx);
        if (!administrator) {
            throw new ForbiddenError();
        }
        // A User who is also an Administrator would carry the Administrator's permissions into
        // the session.
        const userIsAdministrator = await this.connection
            .getRepository(ctx, Administrator)
            .exists({ where: { user: { id: customer.user.id } } });
        if (userIsAdministrator) {
            throw new ForbiddenError();
        }
        const { impersonationStrategy } = this.configService.authOptions.customerImpersonation;
        if (impersonationStrategy && !(await impersonationStrategy.canImpersonate(ctx, customer))) {
            throw new ForbiddenError();
        }
        const code = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + CODE_DURATION_MS);
        await this.connection.getRepository(ctx, CustomerImpersonationCode).save(
            new CustomerImpersonationCode({
                codeHash: this.hashCode(code),
                expiresAt,
                administratorId: administrator.id,
                customerId: customer.id,
                storeId: this.isGlobalImpersonator(ctx) ? null : ctx.storeId,
            }),
        );
        const storefrontUrl = await impersonationStrategy?.getStorefrontUrl?.(ctx, {
            code,
            customer,
            expiresAt,
        });
        return { code, expiresAt, storefrontUrl };
    }

    /**
     * @description
     * Exchanges a one-time code for an impersonation session in the Store of the context. The
     * code is deleted, so it can be used once only. The same error is returned whether the code is
     * unknown, used, expired, for another Store, or for a Customer of another
     * {@link CustomerPool}, so that the caller learns nothing about the code.
     */
    async startSession(
        ctx: RequestContext,
        code: string,
    ): Promise<AuthenticatedSession | InvalidImpersonationCodeError> {
        const codeRepository = this.connection.getRepository(ctx, CustomerImpersonationCode);
        const row = await codeRepository.findOne({
            where: { codeHash: this.hashCode(code) },
            relations: { customer: { user: true } },
        });
        if (!row) {
            return new InvalidImpersonationCodeError();
        }
        // The delete is the single-use check: of two concurrent exchanges, only one deletes the row
        const { affected } = await codeRepository.delete({ id: row.id });
        if (affected !== 1 || row.expiresAt < new Date()) {
            return new InvalidImpersonationCodeError();
        }
        const storeMatches = row.storeId == null || idsAreEqual(row.storeId, ctx.store?.id);
        const { customer } = row;
        if (!storeMatches || !customer.user || customer.deletedAt) {
            return new InvalidImpersonationCodeError();
        }
        if (!idsAreEqual(customer.poolId, await getActivePoolId(ctx, this.connection))) {
            return new InvalidImpersonationCodeError();
        }
        const { sessionDuration = '30m' } = this.configService.authOptions.customerImpersonation;
        const durationMs =
            typeof sessionDuration === 'string' ? ms(sessionDuration as StringValue) : sessionDuration;
        const session = await this.sessionService.createImpersonationSession(
            ctx,
            customer.user,
            row.administratorId,
            new Date(Date.now() + durationMs),
            row.storeId,
        );
        await this.eventBus.publish(
            new CustomerImpersonationEvent(ctx, 'started', {
                sessionId: session.id,
                administratorId: row.administratorId,
                customerId: customer.id,
            }),
        );
        return session;
    }

    /**
     * @description
     * Returns the Administrator and the end of the session if the context is an impersonation
     * session, else `undefined`.
     */
    async getActiveImpersonation(
        ctx: RequestContext,
    ): Promise<{ administrator: Administrator; expiresAt: Date } | undefined> {
        const { impersonatingAdministratorId, session } = ctx;
        if (impersonatingAdministratorId == null || !session) {
            return;
        }
        const administrator = await this.connection
            .getRepository(ctx, Administrator)
            .findOne({ where: { id: impersonatingAdministratorId } });
        if (!administrator) {
            return;
        }
        return { administrator, expiresAt: new Date(session.expires) };
    }

    /**
     * @description
     * Lists the impersonation sessions which have not expired, of the Customers which the context
     * can see. Outside a global context of an administrator with the global permission, only the
     * sessions bound to the Store of the context are listed.
     */
    async findAll(
        ctx: RequestContext,
        options?: CustomerImpersonationSessionListOptions,
    ): Promise<PaginatedList<CustomerImpersonationSession>> {
        const qb = this.listQueryBuilder.build(AuthenticatedSession, this.toEntityListOptions(options), {
            ctx,
            relations: ['impersonatingAdministrator'],
            where: { impersonatingAdministratorId: Not(IsNull()) },
        });
        qb.innerJoinAndMapOne(
            `${qb.alias}.customer`,
            Customer,
            'customer',
            `customer.user = ${qb.alias}.user AND customer.deletedAt IS NULL`,
        ).andWhere(`${qb.alias}.expires > :now`, { now: new Date() });
        if (!this.isGlobalImpersonator(ctx)) {
            qb.andWhere(`${qb.alias}.impersonationStoreId = :impersonationStoreId`, {
                impersonationStoreId: ctx.storeId,
            });
        }
        const [sessions, totalItems] = await restrictToVisibleCustomers(
            ctx,
            qb,
            'customer',
        ).getManyAndCount();
        return {
            items: sessions.map(session => ({
                id: session.id,
                createdAt: session.createdAt,
                updatedAt: session.updatedAt,
                expiresAt: session.expires,
                customer: (session as AuthenticatedSession & { customer: Customer }).customer,
                administrator: session.impersonatingAdministrator as Administrator,
            })),
            totalItems,
        };
    }

    /**
     * @description
     * Ends an impersonation session of a Customer which the context can see.
     */
    async endSession(ctx: RequestContext, sessionId: ID): Promise<void> {
        const session = (await this.findAll(ctx, { filter: { id: { eq: String(sessionId) } } })).items[0];
        if (!session) {
            throw new EntityNotFoundError('CustomerImpersonationSession', sessionId);
        }
        await this.deleteSession(ctx, sessionId, 'ended-by-administrator');
    }

    /**
     * @description
     * Ends the given impersonation session because the storefront logged out. The other sessions
     * of the Customer stay logged in.
     */
    async endSessionOnLogout(ctx: RequestContext, sessionId: ID): Promise<void> {
        await this.deleteSession(ctx, sessionId, 'logout');
    }

    private async deleteSession(
        ctx: RequestContext,
        sessionId: ID,
        reason: 'logout' | 'ended-by-administrator',
    ): Promise<void> {
        const session = await this.connection.getRepository(ctx, AuthenticatedSession).findOne({
            where: { id: sessionId, impersonatingAdministratorId: Not(IsNull()) },
            relations: { user: true },
        });
        if (!session || session.impersonatingAdministratorId == null) {
            return;
        }
        const customer = await this.connection
            .getRepository(ctx, Customer)
            .findOne({ where: { user: { id: session.user.id } } });
        await this.sessionService.deleteSession(ctx, session);
        if (customer) {
            await this.eventBus.publish(
                new CustomerImpersonationEvent(
                    ctx,
                    'ended',
                    {
                        sessionId: session.id,
                        administratorId: session.impersonatingAdministratorId,
                        customerId: customer.id,
                    },
                    reason,
                ),
            );
        }
    }

    /**
     * Whether the context may impersonate in every Store: a global context of an administrator who
     * holds the permission through a global role assignment.
     */
    private isGlobalImpersonator(ctx: RequestContext): boolean {
        return ctx.isGlobal && ctx.userHasPermissions([Permission.ImpersonateCustomer], { kind: 'global' });
    }

    private hashCode(code: string): string {
        return crypto.createHash('sha256').update(code).digest('hex');
    }

    /**
     * The GraphQL field `expiresAt` is the `expires` column of the session. Renames it in the sort
     * and filter of the list options.
     */
    private toEntityListOptions(options?: CustomerImpersonationSessionListOptions): any {
        if (!options) {
            return options;
        }
        const rename = (value: any): any => {
            if (Array.isArray(value)) {
                return value.map(rename);
            }
            if (value && typeof value === 'object') {
                return Object.fromEntries(
                    Object.entries(value).map(([key, v]) => [
                        key === 'expiresAt' ? 'expires' : key,
                        key === '_and' || key === '_or' ? rename(v) : v,
                    ]),
                );
            }
            return value;
        };
        return { ...options, sort: rename(options.sort), filter: rename(options.filter) };
    }
}
