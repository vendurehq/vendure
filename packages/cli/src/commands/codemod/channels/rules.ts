import { Node, PropertyAccessExpression, SyntaxKind, Type } from 'ts-morph';

/**
 * What a read of `ctx.channel` or `ctx.channelId` needs in the v4 model, where a Channel is split
 * into a Store (catalog, orders, stock settings), a Market (currency, languages, tax settings),
 * a SalesChannel (storefront token) and a CustomerPool (customer identity).
 */
export type ChannelReadIntent = 'store' | 'market' | 'salesChannel' | 'pool' | 'global' | 'unknown';

export interface TextEdit {
    start: number;
    end: number;
    text: string;
}

export type ChannelReadDecision =
    | { action: 'rewrite'; intent: ChannelReadIntent; edits: TextEdit[]; reason: string }
    | { action: 'flag'; intent: ChannelReadIntent; message: string };

/**
 * Channel fields whose new home is clear. `ctx.channel.<key>` becomes `ctx.<value>`.
 * A Store has a default language; a global context, which has no Store, uses the language in
 * the config, so `defaultLanguageCode` is flagged instead when the read looks like it runs there.
 */
export const FIELD_REWRITES: Record<string, { target: 'store' | 'market'; field: string }> = {
    defaultCurrencyCode: { target: 'market', field: 'currencyCode' },
    pricesIncludeTax: { target: 'market', field: 'pricesIncludeTax' },
    defaultTaxZone: { target: 'market', field: 'defaultTaxZone' },
    defaultShippingZone: { target: 'market', field: 'defaultShippingZone' },
    taxCountryCode: { target: 'market', field: 'taxCountryCode' },
    availableLanguageCodes: { target: 'market', field: 'availableLanguageCodes' },
    defaultLanguageCode: { target: 'store', field: 'defaultLanguageCode' },
    trackInventory: { target: 'store', field: 'trackInventory' },
    outOfStockThreshold: { target: 'store', field: 'outOfStockThreshold' },
};

/** Core entities that are assigned to, or owned by, one Store. */
export const STORE_ENTITIES = new Set([
    'Product',
    'ProductVariant',
    'Collection',
    'Facet',
    'FacetValue',
    'Asset',
    'ProductOptionGroup',
    'ProductOption',
    'Promotion',
    'ShippingMethod',
    'PaymentMethod',
    'StockLocation',
    'StockLevel',
    'Order',
    'OrderLine',
]);
const POOL_ENTITIES = new Set(['Customer', 'CustomerGroup', 'Address']);
const PRICE_ENTITIES = new Set(['ProductVariantPrice']);
const PERMISSION_ENTITIES = new Set(['Role', 'RoleAssignment', 'ApiKey', 'Administrator', 'McpOauthGrant']);

/** Calls that take the channel's id as an argument together with the entity they query. */
const ENTITY_CALL =
    /(findOneInChannel|findByIdsInChannel|findInChannel|getEntityOrThrow|findOneOrFail|build)$/;
const TAX_STRATEGY_CALL = /determineTaxZone|resolveTaxCountryCode|findIncludedTaxRate/;
const IDENTITY_SCOPE_CALL = /isCustomerInChannelScope|getScopeForChannel/;
const ROLE_SCOPE =
    /roleAssignment|replaceRolesOnChannel|userHasPermissionOnChannel|userHasAllPermissions|assignRole|createRoleEntity|createAssignments/i;
const CONFIG_LANGUAGE_DEFAULT = /configService\.defaultLanguageCode|DEFAULT_LANGUAGE_CODE/;
const GLOBAL_CHECK = /\bisGlobal\b|DEFAULT_CHANNEL_CODE/;

export const Hints = {
    store: 'ctx.store',
    storeId: 'ctx.storeId',
    market: 'ctx.market',
    marketId: 'ctx.marketId',
    salesChannel: 'ctx.salesChannel',
    pool: 'ctx.pool',
    isGlobal: 'ctx.isGlobal',
} as const;

const VENDURE_CORE_PATH = /[\\/](@vendure[\\/]core|packages[\\/]core[\\/]src)[\\/]/;

/**
 * True if the type is `RequestContext` from `@vendure/core`, a subclass of it, or a union that
 * contains one. A project's own class called `RequestContext` is not matched.
 */
export function isRequestContextType(type: Type, depth = 0): boolean {
    if (depth > 5) {
        return false;
    }
    if (type.isUnion()) {
        return type.getUnionTypes().some(member => isRequestContextType(member, depth + 1));
    }

    const symbol = type.getSymbol();
    if (
        symbol?.getName() === 'RequestContext' &&
        symbol.getDeclarations().some(d => VENDURE_CORE_PATH.test(d.getSourceFile().getFilePath()))
    ) {
        return true;
    }
    return type.getBaseTypes().some(base => isRequestContextType(base, depth + 1));
}

/**
 * True if the identifier names a symbol declared in `@vendure/core`, such as the `Product` class.
 */
export function isCoreSymbol(node: Node): boolean {
    let symbol = node.getSymbol();
    if (symbol?.isAlias()) {
        symbol = symbol.getAliasedSymbol() ?? symbol;
    }
    return !!symbol?.getDeclarations().some(d => VENDURE_CORE_PATH.test(d.getSourceFile().getFilePath()));
}

function flag(intent: ChannelReadIntent, reason: string, hint?: string): ChannelReadDecision {
    const sentence = /[.?]$/.test(reason) ? reason : `${reason}.`;
    return { action: 'flag', intent, message: hint ? `${sentence} Likely ${hint}.` : sentence };
}

function rename(node: Node, text: string): TextEdit {
    return { start: node.getStart(), end: node.getEnd(), text };
}

interface ReadContext {
    /** `ctx.channel` or `ctx.channelId` */
    access: PropertyAccessExpression;
    /** The outermost property access of the chain, such as `ctx.channel.code` */
    chain: Node;
    /** The access of a field of the channel, such as `ctx.channel!.code` */
    fieldAccess?: PropertyAccessExpression;
    /** The node whose parent uses the value, past `!`, `(...)` and `as` */
    use: Node;
    statementText: string;
    calleeText: string;
    entity?: { name: string; isCore: boolean };
}

/**
 * Decides what to do with one read of `ctx.channel` or `ctx.channelId`. A read is rewritten only
 * when its target is clear from the read alone; everything else gets a flag that says why, with
 * the likely replacement when there is one.
 */
export function decideChannelRead(access: PropertyAccessExpression): ChannelReadDecision {
    const read = describeRead(access);
    if (access.getName() === 'channelId') {
        return decideChannelId(read, access.getNameNode());
    }
    const fieldAccess = read.fieldAccess;
    const field = fieldAccess?.getName();
    if (!fieldAccess || !field) {
        return decideWholeChannel(read, access);
    }
    if (field === 'id') {
        if (fieldAccess.hasQuestionDotToken()) {
            return flag(
                'store',
                'ctx.channel?.id: the id accessors throw when their scope is not set, so an optional read needs a decision',
                Hints.storeId,
            );
        }
        // ctx.channel.id -> ctx.storeId (the rewrite covers `channel.id`)
        const decision = decideChannelId(read, access.getNameNode());
        if (decision.action === 'rewrite') {
            const target = decision.edits[0].text;
            return {
                ...decision,
                edits: [{ start: access.getNameNode().getStart(), end: fieldAccess.getEnd(), text: target }],
            };
        }
        return decision;
    }
    const rewrite = FIELD_REWRITES[field];
    if (rewrite) {
        if (field === 'defaultLanguageCode' && mayRunInGlobalContext(read)) {
            return flag(
                'store',
                'defaultLanguageCode moves to the Store, but this read looks like a translation fallback ' +
                    'that also runs in a global context, which has no Store and uses the default language in the config',
                'ctx.isGlobal ? <config default language> : ctx.store.defaultLanguageCode',
            );
        }
        // ctx.store and ctx.market are optional, so a plain `.` becomes `?.`; `?.` and `!` are kept
        const isDirect = fieldAccess.getExpression() === access && !fieldAccess.hasQuestionDotToken();
        const edits = [rename(access.getNameNode(), isDirect ? `${rewrite.target}?` : rewrite.target)];
        if (rewrite.field !== field) {
            edits.push(rename(fieldAccess.getNameNode(), rewrite.field));
        }
        return {
            action: 'rewrite',
            intent: rewrite.target,
            edits,
            reason: `${field} -> ${rewrite.target}?.${rewrite.field}`,
        };
    }
    if (field === 'code' && /DEFAULT_CHANNEL_CODE/.test(read.statementText)) {
        return flag(
            'global',
            'Compares with the default channel code, which v4 removes: the global scope replaces the default channel',
            Hints.isGlobal,
        );
    }
    if (field === 'code') {
        return flag(
            'unknown',
            'ctx.channel.code used as a key or label: the Store and the SalesChannel each have their own code',
            'ctx.store.code',
        );
    }
    if (field === 'token') {
        return flag(
            'salesChannel',
            'The channel token becomes the SalesChannel token, but rebuilding a context needs the Store and Market ids, not a token',
            'ctx.salesChannel.token, or ctx.storeId and ctx.marketId in a job payload',
        );
    }
    if (field === 'customFields') {
        return flag(
            'store',
            'Channel custom fields move to the Store; a field that varies by region may belong on the Market',
            'ctx.store.customFields',
        );
    }
    if (field === 'availableCurrencyCodes') {
        return flag('market', 'A Market has exactly one currency', 'ctx.market.currencyCode');
    }
    if (field === 'seller' || field === 'sellerId') {
        return flag('unknown', `ctx.channel.${field}: a seller is no longer reached through the channel`);
    }
    return flag('unknown', `ctx.channel.${field} has no mapped home in Store, Market or SalesChannel`);
}

function decideWholeChannel(read: ReadContext, access: PropertyAccessExpression): ChannelReadDecision {
    const parent = read.use.getParent();
    if (TAX_STRATEGY_CALL.test(read.calleeText)) {
        return {
            action: 'rewrite',
            intent: 'market',
            edits: [rename(access.getNameNode(), 'market')],
            reason: 'tax zone and tax country come from the Market',
        };
    }
    if (/resolveOutOfStockThreshold/.test(read.calleeText)) {
        return {
            action: 'rewrite',
            intent: 'store',
            edits: [rename(access.getNameNode(), 'store')],
            reason: 'the out-of-stock threshold is a Store setting',
        };
    }
    if (IDENTITY_SCOPE_CALL.test(read.calleeText)) {
        return flag('pool', 'Customer identity is scoped by the CustomerPool', Hints.pool);
    }
    if (parent && (Node.isReturnStatement(parent) || Node.isArrowFunction(parent))) {
        return flag(
            'unknown',
            'Returns the whole Channel: does the caller need the Store, the Market or the SalesChannel?',
        );
    }
    return flag(
        'unknown',
        'Passes the whole Channel on: does the callee need the Store, the Market or the SalesChannel?',
    );
}

function decideChannelId(read: ReadContext, name: Node): ChannelReadDecision {
    const lineText = read.statementText.split('\n')[0];
    const entity = read.entity;
    if (/ActiveTaxZone|TaxZone/.test(read.calleeText)) {
        return {
            action: 'rewrite',
            intent: 'market',
            edits: [rename(name, 'marketId')],
            reason: 'the tax zone cache key is per Market',
        };
    }
    if (entity && PERMISSION_ENTITIES.has(entity.name)) {
        return flag(
            'unknown',
            `Permission scope (${entity.name}): a role is held globally, in a Store or for a Seller`,
        );
    }
    if (ROLE_SCOPE.test(read.calleeText + read.statementText.slice(0, 200))) {
        return flag('unknown', 'Permission scope: a role is held globally, in a Store or for a Seller');
    }
    if (entity && POOL_ENTITIES.has(entity.name)) {
        return flag('pool', `${entity.name} belongs to the CustomerPool`, Hints.pool);
    }
    if (entity && PRICE_ENTITIES.has(entity.name)) {
        return flag(
            'market',
            `${entity.name}: prices are owned by a Store or Seller and apply in Markets`,
            'ctx.marketId and the price owner',
        );
    }
    if (entity && entity.isCore && STORE_ENTITIES.has(entity.name)) {
        return {
            action: 'rewrite',
            intent: 'store',
            edits: [rename(name, 'storeId')],
            reason: `${entity.name} is Store-scoped`,
        };
    }
    if (entity) {
        return flag(
            'unknown',
            `${entity.name}: whether it belongs to a Store, the CustomerPool or a Seller cannot be inferred`,
            `${Hints.storeId} if it becomes StoreAware`,
        );
    }
    if (/cache|key/i.test(read.calleeText + lineText)) {
        return flag(
            'unknown',
            'Cache key: it depends on what the cached value varies by',
            `${Hints.storeId} or ${Hints.marketId}`,
        );
    }
    if (
        /\.channels\b|channels:|\.channel\b/.test(read.statementText.slice(0, 400)) ||
        /idsAreEqual/.test(read.calleeText)
    ) {
        return flag(
            'unknown',
            'Membership test against a channels relation: is the entity StoreAware, in the CustomerPool, or something else?',
            `${Hints.storeId} for a StoreAware entity`,
        );
    }
    return flag('unknown', 'ctx.channelId used with no recognisable intent', `${Hints.storeId}`);
}

/**
 * A `defaultLanguageCode` read that falls back to the config's default language, reads an
 * optional context, or sits next to a global-scope check is written to work without a Store.
 */
function mayRunInGlobalContext(read: ReadContext): boolean {
    const receiver = read.access.getExpression();
    if (read.access.hasQuestionDotToken() || receiver.getType().isNullable()) {
        return true;
    }
    const parent = read.use.getParent();
    if (Node.isBinaryExpression(parent)) {
        const operator = parent.getOperatorToken().getKind();
        if (operator === SyntaxKind.QuestionQuestionToken || operator === SyntaxKind.BarBarToken) {
            return true;
        }
    }
    if (Node.isArrayLiteralExpression(parent)) {
        if (parent.getElements().some(element => CONFIG_LANGUAGE_DEFAULT.test(element.getText()))) {
            return true;
        }
    }
    const fn = read.access.getFirstAncestor(
        a =>
            Node.isFunctionDeclaration(a) ||
            Node.isMethodDeclaration(a) ||
            Node.isArrowFunction(a) ||
            Node.isFunctionExpression(a),
    );
    return !!fn && GLOBAL_CHECK.test(fn.getText());
}

function describeRead(access: PropertyAccessExpression): ReadContext {
    // ctx.channel.code, ctx.channel?.code and ctx.channel!.code
    let base: Node = access;
    while (Node.isNonNullExpression(base.getParent())) {
        base = base.getParentOrThrow();
    }
    const baseParent = base.getParent();
    const fieldAccess =
        Node.isPropertyAccessExpression(baseParent) && baseParent.getExpression() === base
            ? baseParent
            : undefined;
    let chain: Node = fieldAccess ?? access;
    for (
        let next = chain.getParent();
        next && Node.isPropertyAccessExpression(next) && next.getExpression() === chain;
        next = chain.getParent()
    ) {
        chain = next;
    }
    let use: Node = chain;
    for (
        let next = use.getParent();
        next &&
        (Node.isNonNullExpression(next) || Node.isParenthesizedExpression(next) || Node.isAsExpression(next));
        next = use.getParent()
    ) {
        use = next;
    }
    const statement = access.getFirstAncestor(a => Node.isStatement(a));
    const parent = use.getParent();
    let calleeText = '';
    if (parent && Node.isCallExpression(parent) && parent.getExpression() !== use) {
        calleeText = parent.getExpression().getText();
    } else if (parent && Node.isPropertyAssignment(parent)) {
        const call = parent.getParent()?.getParent();
        if (call && Node.isCallExpression(call)) {
            calleeText = call.getExpression().getText();
        }
    }
    return {
        access,
        chain,
        fieldAccess,
        use,
        statementText: statement?.getText() ?? '',
        calleeText,
        entity: findQueriedEntity(access),
    };
}

/**
 * Finds the entity queried by the call that encloses the read in its arguments, such as
 * `Product` in `findOneInChannel(ctx, Product, id, ctx.channelId)` or
 * `getRepository(ctx, Product).find({ where: { channels: { id: ctx.channelId } } })`.
 * Only calls within the read's statement are searched, so an unrelated query nearby is not used.
 */
function findQueriedEntity(access: Node): { name: string; isCore: boolean } | undefined {
    for (let node = access.getParent(); node && !Node.isStatement(node); node = node.getParent()) {
        if (!Node.isCallExpression(node)) {
            continue;
        }
        const args = node.getArguments();
        if (!args.some(arg => arg.getPos() <= access.getPos() && access.getEnd() <= arg.getEnd())) {
            continue;
        }
        if (ENTITY_CALL.test(node.getExpression().getText())) {
            const arg = args.find(a => Node.isIdentifier(a) && /^[A-Z]/.test(a.getText()));
            if (arg) {
                return { name: arg.getText(), isCore: isCoreSymbol(arg) };
            }
        }
        // Walk the callee's receiver chain for getRepository(ctx, X)
        let callee: Node | undefined = node.getExpression();
        while (callee) {
            if (Node.isCallExpression(callee)) {
                if (/getRepository$/.test(callee.getExpression().getText())) {
                    const arg = callee.getArguments()[1];
                    if (arg && Node.isIdentifier(arg) && /^[A-Z]/.test(arg.getText())) {
                        return { name: arg.getText(), isCore: isCoreSymbol(arg) };
                    }
                }
                callee = callee.getExpression();
            } else if (Node.isPropertyAccessExpression(callee) || Node.isNonNullExpression(callee)) {
                callee = callee.getExpression();
            } else {
                break;
            }
        }
    }
    return undefined;
}
