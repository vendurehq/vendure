import { ServerConfigService } from '@vendure/admin-ui/core';

const DAY_MS = 24 * 60 * 60 * 1000;

export type AdministratorSignInMethod = 'invite' | 'password';

export interface AdministratorSignInOptions {
    /** At least one admin authentication strategy can invite administrators by email. */
    canInvite: boolean;
    /**
     * A password can be set: the native strategy is configured, or no strategy can invite, in
     * which case the form works as it did before invites existed.
     */
    canSetPassword: boolean;
}

/**
 * Works out which ways of signing in the create form can offer, based on the
 * configured admin authentication strategies.
 */
export function getAdministratorSignInOptions(
    serverConfigService: ServerConfigService,
): AdministratorSignInOptions {
    const strategies = serverConfigService.getAdminAuthenticationStrategies();
    const canInvite = strategies.some(strategy => strategy.canInviteAdministrators);
    const canSetPassword = !canInvite || strategies.some(strategy => strategy.name === 'native');
    return { canInvite, canSetPassword };
}

/**
 * The number of whole days left before the invite expires, at least 1 while it is pending.
 */
export function getInviteDaysLeft(expiresAt: string): number {
    return Math.max(1, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY_MS));
}
