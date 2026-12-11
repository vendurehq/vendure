/**
 * Stands in for the EmailPlugin in the Dashboard e2e tests: it keeps the token of the latest
 * administrator invite for each email address, and exposes it to the SuperAdmin through a query,
 * so that a test can open the invite link the email would have contained.
 *
 * NOTE: This file uses NestJS parameter decorators and must be
 * compiled with SWC (which supports emitDecoratorMetadata).
 * The global-setup.ts handles this automatically.
 */
import { OnApplicationBootstrap } from '@nestjs/common';
import { Args, Query, Resolver } from '@nestjs/graphql';
import {
    AdministratorInvitedEvent,
    Allow,
    EventBus,
    Permission,
    PluginCommonModule,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';

const inviteTokens = new Map<string, string>();

@Resolver()
class AdminInviteMailboxResolver {
    @Query()
    @Allow(Permission.SuperAdmin)
    e2eAdministratorInviteToken(@Args() args: { emailAddress: string }) {
        return inviteTokens.get(args.emailAddress) ?? null;
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    adminApiExtensions: {
        schema: gql`
            extend type Query {
                e2eAdministratorInviteToken(emailAddress: String!): String
            }
        `,
        resolvers: [AdminInviteMailboxResolver],
    },
})
export class AdminInviteMailboxPlugin implements OnApplicationBootstrap {
    constructor(private readonly eventBus: EventBus) {}

    onApplicationBootstrap() {
        this.eventBus.ofType(AdministratorInvitedEvent).subscribe(event => {
            const token = event.user.getNativeAuthenticationMethod().verificationToken;
            if (token) {
                inviteTokens.set(event.administrator.emailAddress, token);
            }
        });
    }
}
