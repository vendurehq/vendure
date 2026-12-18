import { AdministratorInvitedEvent } from '@vendure/core';

import { defineEmail } from '../../define-email';
import { markPackageDefault } from '../../template/email-template';
import { findSampleAdministrator } from '../account-helpers';

import { AdminInviteTemplate } from './template';

/**
 * Describes how long an invite link works for, e.g. "7 days" or "12 hours".
 */
function describeLinkLifetime(invitedAt: Date | null | undefined, expiresAt: Date): string {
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
 * @description
 * Sent when an administrator is invited, and again when the invite is resent. Needs the
 * `adminInviteUrl` global template variable, the accept-invite page of the Dashboard.
 *
 * @docsCategory core plugins/Email
 * @docsPage Default emails
 * @since 4.0.0
 */
export const adminInviteEmail = defineEmail({
    type: 'admin-invite',
    label: 'Administrator invite',
    event: AdministratorInvitedEvent,
    data: ({ event }) => ({
        inviteToken: event.user.getNativeAuthenticationMethod().verificationToken ?? '',
        firstName: event.administrator.firstName,
        invitedByName: event.invitedBy
            ? `${event.invitedBy.firstName} ${event.invitedBy.lastName}`.trim()
            : undefined,
        inviteLinkLifetime: describeLinkLifetime(event.administrator.invitedAt, event.expiresAt),
    }),
    recipient: ({ event }) => event.administrator.emailAddress,
    template: markPackageDefault(AdminInviteTemplate),
    sample: async input => {
        const found = await findSampleAdministrator(input);
        if (!found) {
            return undefined;
        }
        const nativeAuth = found.user.getNativeAuthenticationMethod();
        // Never the stored token: the preview HTML must not contain a working link.
        nativeAuth.verificationToken = 'sample-invite-token';
        const invitedAt = new Date();
        found.administrator.invitedAt = found.administrator.invitedAt ?? invitedAt;
        const expiresAt = new Date(found.administrator.invitedAt.getTime() + 7 * 24 * 60 * 60 * 1000);
        return new AdministratorInvitedEvent(
            input.ctx,
            found.administrator,
            found.user,
            undefined,
            expiresAt,
        );
    },
});
