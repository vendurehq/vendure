/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { OrderType } from '@vendure/common/lib/generated-types';
import {
    AccountRegistrationEvent,
    AdministratorInvitedEvent,
    AdministratorPasswordResetEvent,
    ConfigService,
    EntityHydrator,
    IdentifierChangeRequestEvent,
    Injector,
    Logger,
    NativeAuthenticationMethod,
    Order,
    OrderStateTransitionEvent,
    PasswordResetEvent,
    RequestContext,
    ShippingLine,
} from '@vendure/core';
import { Request } from 'express';

import { EMAIL_PLUGIN_OPTIONS, loggerCtx } from '../constants';
import { EmailEventListener } from '../event-listener';
import { EmailPluginOptions } from '../types';

import { EmailEventHandler } from './event-handler';
import {
    mockAccountRegistrationEvent,
    mockAdminInviteEvent,
    mockAdminPasswordResetEvent,
    mockEmailAddressChangeEvent,
    mockOrderStateTransitionEvent,
    mockPasswordResetEvent,
} from './mock-events';

/**
 * @deprecated Use `orderConfirmationEmail` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export const orderConfirmationHandler = new EmailEventListener('order-confirmation')
    .on(OrderStateTransitionEvent)
    .filter(
        event =>
            event.toState === 'PaymentSettled' &&
            event.fromState !== 'Modifying' &&
            !!event.order.customer &&
            // The customer gets one email, about the whole order
            event.order.type !== OrderType.Seller,
    )
    .loadData(async ({ event, injector }) => {
        const entityHydrator = injector.get(EntityHydrator);
        await entityHydrator.hydrate(event.ctx, event.order, {
            relations: ['lines.featuredAsset', 'shippingLines.shippingMethod', 'surcharges'],
        });

        transformOrderLineAssetUrls(event.ctx, event.order, injector);
        const shippingLines = shippingLinesWithMethod(event.order);
        return { shippingLines };
    })
    .setRecipient(event => event.order.customer!.emailAddress)
    .setFrom('{{ fromAddress }}')
    .setSubject('Order confirmation for #{{ order.code }}')
    .setTemplateVars(event => ({ order: event.order, shippingLines: event.data.shippingLines }))
    .setMockEvent(mockOrderStateTransitionEvent);

/**
 * @deprecated Use `emailVerificationEmail` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export const emailVerificationHandler = new EmailEventListener('email-verification')
    .on(AccountRegistrationEvent)
    .filter(event => !!event.user.getNativeAuthenticationMethod().identifier)
    .filter(event => {
        const nativeAuthMethod = event.user.authenticationMethods.find(
            m => m instanceof NativeAuthenticationMethod,
        );
        return (nativeAuthMethod && !!nativeAuthMethod.identifier) || false;
    })
    .setRecipient(event => event.user.identifier)
    .setFrom('{{ fromAddress }}')
    .setSubject('Please verify your email address')
    .setTemplateVars(event => ({
        verificationToken: event.user.getNativeAuthenticationMethod().verificationToken,
    }))
    .setMockEvent(mockAccountRegistrationEvent);

/**
 * @deprecated Use `passwordResetEmail` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export const passwordResetHandler = new EmailEventListener('password-reset')
    .on(PasswordResetEvent)
    .setRecipient(event => event.user.identifier)
    .setFrom('{{ fromAddress }}')
    .setSubject('Forgotten password reset')
    .setTemplateVars(event => ({
        passwordResetToken: event.user.getNativeAuthenticationMethod().passwordResetToken,
    }))
    .setMockEvent(mockPasswordResetEvent);

/**
 * @deprecated Use `adminPasswordResetEmail` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export const adminPasswordResetHandler = new EmailEventListener('admin-password-reset')
    .on(AdministratorPasswordResetEvent)
    .loadData(async ({ injector }) => {
        // Existing projects will not have this variable set when upgrading, in which case
        // the reset link in the email would silently render as a dead relative URL.
        const { globalTemplateVars } = injector.get<EmailPluginOptions>(EMAIL_PLUGIN_OPTIONS);
        if (typeof globalTemplateVars !== 'function' && globalTemplateVars?.adminPasswordResetUrl == null) {
            Logger.warn(
                'The "adminPasswordResetUrl" global template variable is not set, so the reset link in the ' +
                    '"admin-password-reset" email will not work. Set it in the EmailPlugin `globalTemplateVars` ' +
                    'to the URL of your Dashboard password reset page, e.g. "https://my-server.com/dashboard/reset-password".',
                loggerCtx,
            );
        }
        return {};
    })
    .setRecipient(event => event.administrator.emailAddress)
    .setFrom('{{ fromAddress }}')
    .setSubject('Forgotten password reset')
    .setTemplateVars(event => ({
        passwordResetToken: event.user.getNativeAuthenticationMethod().passwordResetToken,
    }))
    .setMockEvent(mockAdminPasswordResetEvent);

/**
 * Describes how long an invite link works for, e.g. "7 days" or "12 hours", for the invite email.
 */
function describeLinkLifetime(invitedAt: Date | null, expiresAt: Date): string {
    const lifetimeMs = expiresAt.getTime() - (invitedAt ?? new Date()).getTime();
    const units: Array<[string, number]> = [
        ['day', 24 * 60 * 60 * 1000],
        ['hour', 60 * 60 * 1000],
        ['minute', 60 * 1000],
    ];
    for (const [unit, unitMs] of units) {
        const count = Math.floor(lifetimeMs / unitMs);
        if (count >= 1) {
            return `${count} ${unit}${count === 1 ? '' : 's'}`;
        }
    }
    return 'less than a minute';
}

/**
 * @deprecated Use `adminInviteEmail` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export const adminInviteHandler = new EmailEventListener('admin-invite')
    .on(AdministratorInvitedEvent)
    .loadData(({ injector }) => {
        // Without this variable, the invite link would render as a dead relative URL. The check runs
        // here and not at plugin init, so that it warns only in projects which use this handler and
        // send invites, and it repeats with each invite whose email has a broken link. It adds no
        // template data.
        const { globalTemplateVars } = injector.get<EmailPluginOptions>(EMAIL_PLUGIN_OPTIONS);
        if (typeof globalTemplateVars !== 'function' && globalTemplateVars?.adminInviteUrl == null) {
            Logger.warn(
                'The "adminInviteUrl" global template variable is not set, so the link in the ' +
                    '"admin-invite" email will not work. Set it in the EmailPlugin `globalTemplateVars` ' +
                    'to the URL of your Dashboard accept-invite page, e.g. "https://my-server.com/dashboard/accept-invite".',
                loggerCtx,
            );
        }
        return Promise.resolve({});
    })
    .setRecipient(event => event.administrator.emailAddress)
    .setFrom('{{ fromAddress }}')
    .setSubject("You've been invited as an administrator")
    .setTemplateVars(event => ({
        inviteToken: event.user.getNativeAuthenticationMethod().verificationToken,
        firstName: event.administrator.firstName,
        invitedByName: event.invitedBy
            ? `${event.invitedBy.firstName} ${event.invitedBy.lastName}`.trim()
            : undefined,
        inviteExpiresAt: event.expiresAt,
        inviteLinkLifetime: describeLinkLifetime(event.administrator.invitedAt, event.expiresAt),
    }))
    .setMockEvent(mockAdminInviteEvent);

/**
 * @deprecated Use `emailAddressChangeEmail` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export const emailAddressChangeHandler = new EmailEventListener('email-address-change')
    .on(IdentifierChangeRequestEvent)
    .setRecipient(event => event.user.getNativeAuthenticationMethod().pendingIdentifier!)
    .setFrom('{{ fromAddress }}')
    .setSubject('Please verify your change of email address')
    .setTemplateVars(event => ({
        identifierChangeToken: event.user.getNativeAuthenticationMethod().identifierChangeToken,
    }))
    .setMockEvent(mockEmailAddressChangeEvent);

/**
 * @deprecated Use `defaultEmails` from `@vendure/email` instead. See
 * https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/email-templates
 */
export const defaultEmailHandlers: Array<EmailEventHandler<any, any>> = [
    orderConfirmationHandler,
    emailVerificationHandler,
    passwordResetHandler,
    adminPasswordResetHandler,
    adminInviteHandler,
    emailAddressChangeHandler,
];

/**
 * @description
 * Applies the configured `AssetStorageStrategy.toAbsoluteUrl()` function to each of the
 * OrderLine's `featuredAsset.preview` properties, so that they can be correctly displayed
 * in the email template.
 * This is required since that step usually happens at the API in middleware, which is not
 * applicable in this context. So we need to do it manually.
 *
 * **Note: Mutates the Order object**
 *
 * @docsCategory core plugins/EmailPlugin
 * @docsPage Email utils
 */
export function transformOrderLineAssetUrls(ctx: RequestContext, order: Order, injector: Injector): Order {
    const { assetStorageStrategy } = injector.get(ConfigService).assetOptions;
    if (assetStorageStrategy.toAbsoluteUrl) {
        const toAbsoluteUrl = assetStorageStrategy.toAbsoluteUrl.bind(assetStorageStrategy);
        for (const line of order.lines) {
            if (line.featuredAsset) {
                line.featuredAsset.preview = toAbsoluteUrl(ctx.req as Request, line.featuredAsset.preview);
            }
        }
    }
    return order;
}

/**
 * @description
 * Ensures that the ShippingLines have a shippingMethod so that we can use the
 * `shippingMethod.name` property in the email template.
 *
 * @docsCategory core plugins/EmailPlugin
 * @docsPage Email utils
 */
export function shippingLinesWithMethod(order: Order): ShippingLine[] {
    const shippingLines: ShippingLine[] = [];

    for (const line of order.shippingLines || []) {
        if (line.shippingMethod) {
            shippingLines.push(line);
        }
    }
    return shippingLines;
}
