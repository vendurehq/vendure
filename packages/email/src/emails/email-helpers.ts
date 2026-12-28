import { LanguageCode } from '@vendure/common/lib/generated-types';
import {
    ConfigService,
    ID,
    Injector,
    RequestContext,
    RequestContextService,
    Store,
    TransactionalConnection,
    User,
} from '@vendure/core';

/**
 * @description
 * The id of an entity as the APIs show it, for links in an email, e.g. to the Dashboard. The
 * configured `EntityIdStrategy` may encode ids.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email helpers
 * @since 4.0.0
 */
export function toApiId(injector: Injector, id: ID): string {
    const strategy = injector.get(ConfigService).entityOptions.entityIdStrategy;
    return String(strategy ? strategy.encodeId(id as any) : id);
}

/**
 * @description
 * The database id of an id given as the APIs show it, e.g. in a `--arg` of the `vendure email` CLI.
 * What a value that is not an id gives depends on the configured `EntityIdStrategy`: the
 * auto-increment strategy returns -1 for it, the UUID strategy returns the string as it is, and a
 * custom strategy may throw.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email helpers
 * @since 4.0.0
 */
export function fromApiId(injector: Injector, value: string): ID {
    const strategy = injector.get(ConfigService).entityOptions.entityIdStrategy;
    return strategy ? strategy.decodeId(value) : value;
}

/**
 * @description
 * Where an email is prepared and sent: see {@link createEmailContext}.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email helpers
 * @since 4.0.0
 */
export interface EmailContextInput {
    /** The Store, or its id. Not needed with a `salesChannelToken`. */
    store?: Store | ID;
    /**
     * The code of a Market of the Store, e.g. the Market of an order. Without it, the context has
     * the Store's default Market.
     */
    marketCode?: string;
    /** A SalesChannel, instead of a Store. The context gets its Store and default Market. */
    salesChannelToken?: string;
    /** The language of the email. Without it, the default language of the Market. */
    languageCode?: LanguageCode;
}

/**
 * @description
 * A context for an email in a Store and Market, for the `context` of an email definition. The
 * context of the event that causes an email is that of whoever caused it, such as an administrator
 * with another UI language, possibly with no Store. An email to a customer is prepared and sent in
 * the Store and Market of what it is about instead, so that the Store's text, branding and the
 * Market's language apply. The administrator of an Admin API event is kept, so that history notes
 * name them.
 *
 * @example
 * ```ts
 * context: async ({ event, injector, languageCode }) =>
 *     createEmailContext(injector, event.ctx, {
 *         store: event.quote.storeId,
 *         marketCode: event.quote.market?.code,
 *         languageCode,
 *     }),
 * ```
 *
 * @docsCategory core plugins/Email
 * @docsPage Email helpers
 * @since 4.0.0
 */
export async function createEmailContext(
    injector: Injector,
    ctx: RequestContext,
    input: EmailContextInput,
): Promise<RequestContext> {
    const user =
        ctx.apiType === 'admin' && ctx.activeUserId
            ? await injector
                  .get(TransactionalConnection)
                  .rawConnection.getRepository(User)
                  .findOne({ where: { id: ctx.activeUserId } })
            : undefined;
    return injector.get(RequestContextService).create({
        req: ctx.req,
        apiType: 'admin',
        store: input.store,
        marketCode: input.marketCode,
        salesChannelToken: input.salesChannelToken,
        languageCode: input.languageCode,
        user: user ?? undefined,
    });
}

/**
 * @description
 * The Store of the context, for the `sample` function of an email definition: sample data is read
 * from one Store. Throws a clear error when the context has no Store.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email helpers
 * @since 4.0.0
 */
export function requireStore(ctx: RequestContext): Store {
    if (!ctx.store) {
        throw new Error('Sample data is read from one Store, and this context has none. Choose a Store.');
    }
    return ctx.store;
}
