import { ConfirmationDialog } from '@/vdb/components/shared/confirmation-dialog.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Button } from '@/vdb/components/ui/button.js';
import { DescriptionList, DescriptionListItem } from '@/vdb/components/ui/description-list.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { api } from '@/vdb/graphql/api.js';
import { VariablesOf } from '@/vdb/graphql/graphql.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { MailIcon } from 'lucide-react';
import { toast } from 'sonner';

import {
    resendAdministratorInviteDocument,
    revokeAdministratorInviteDocument,
} from '../administrators.graphql.js';

export interface AdministratorInviteValue {
    status: 'PENDING' | 'EXPIRED';
    invitedAt: string;
    expiresAt: string;
    invitedBy?: { id: string; firstName: string; lastName: string } | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The number of whole days, rounded up, until the invite expires.
 */
function daysLeft(expiresAt: string): number {
    return Math.max(1, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY_MS));
}

/**
 * Shows whether the administrator is disabled, active, invited or has an expired invite.
 */
export function AdministratorStatusBadge({
    invite,
    enabled = true,
}: Readonly<{ invite?: AdministratorInviteValue | null; enabled?: boolean }>) {
    if (!enabled) {
        return (
            <StatusBadge tone="neutral">
                <Trans>Disabled</Trans>
            </StatusBadge>
        );
    }
    if (!invite) {
        return (
            <StatusBadge tone="success">
                <Trans>Active</Trans>
            </StatusBadge>
        );
    }
    if (invite.status === 'EXPIRED') {
        return (
            <StatusBadge tone="neutral">
                <Trans>Invite expired</Trans>
            </StatusBadge>
        );
    }
    return (
        <StatusBadge tone="warning">
            <Trans>Invited</Trans> ·{' '}
            <Plural value={daysLeft(invite.expiresAt)} one="# day left" other="# days left" />
        </StatusBadge>
    );
}

/**
 * The resend and revoke mutations, with their toasts. The invite link itself never reaches the
 * Dashboard: the server only ever sends it by email.
 */
export function useAdministratorInviteActions({
    onResent,
    onRevoked,
}: {
    onResent?: () => void;
    onRevoked?: () => void;
}) {
    const { t } = useLingui();

    const resend = useMutation({
        mutationFn: (variables: VariablesOf<typeof resendAdministratorInviteDocument>) =>
            api.mutate(resendAdministratorInviteDocument, variables),
        onSuccess: ({ resendAdministratorInvite }) => {
            const emailAddress = resendAdministratorInvite.emailAddress;
            toast.success(t`Invite sent to ${emailAddress}`, {
                description: t`The previous link no longer works.`,
            });
            onResent?.();
        },
        onError: error => {
            toast.error(t`Failed to resend the invite`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });

    const revoke = useMutation({
        mutationFn: (variables: VariablesOf<typeof revokeAdministratorInviteDocument>) =>
            api.mutate(revokeAdministratorInviteDocument, variables),
        onSuccess: ({ revokeAdministratorInvite }) => {
            if (revokeAdministratorInvite.result === 'DELETED') {
                toast.success(t`Invite revoked`);
                onRevoked?.();
            } else {
                toast.error(t`Failed to revoke the invite`, {
                    description: revokeAdministratorInvite.message ?? undefined,
                });
            }
        },
        onError: error => {
            toast.error(t`Failed to revoke the invite`, {
                description: error instanceof Error ? error.message : undefined,
            });
        },
    });

    return {
        resend: (administratorId: string) => resend.mutate({ administratorId }),
        revoke: (administratorId: string) => revoke.mutate({ administratorId }),
        isPending: resend.isPending || revoke.isPending,
    };
}

/**
 * Resend and Revoke buttons for an administrator with a pending or expired invite.
 */
export function AdministratorInviteActions({
    administratorId,
    enabled = true,
    onResent,
    onRevoked,
    fullWidth,
}: Readonly<{
    administratorId: string;
    /** A disabled administrator cannot be sent an invite, so Resend is hidden */
    enabled?: boolean;
    onResent?: () => void;
    onRevoked?: () => void;
    fullWidth?: boolean;
}>) {
    const { t } = useLingui();
    const { resend, revoke, isPending } = useAdministratorInviteActions({ onResent, onRevoked });
    const buttonClassName = fullWidth ? 'w-full' : undefined;

    return (
        <div className={fullWidth ? 'flex flex-col gap-2' : 'flex gap-2 justify-end'}>
            {enabled && (
                <PermissionGuard requires={['CreateAdministrator']}>
                    <Button
                        variant="outline"
                        size={fullWidth ? 'default' : 'sm'}
                        className={buttonClassName}
                        disabled={isPending}
                        onClick={() => resend(administratorId)}
                    >
                        {fullWidth && <MailIcon />}
                        {fullWidth ? <Trans>Resend invite</Trans> : <Trans>Resend</Trans>}
                    </Button>
                </PermissionGuard>
            )}
            <PermissionGuard requires={['DeleteAdministrator']}>
                <ConfirmationDialog
                    title={t`Revoke invite?`}
                    description={t`This deletes the administrator. They can no longer use the invite link.`}
                    confirmText={t`Revoke invite`}
                    destructive
                    onConfirm={() => revoke(administratorId)}
                >
                    <Button
                        variant="outline"
                        size={fullWidth ? 'default' : 'sm'}
                        className={`text-destructive ${buttonClassName ?? ''}`}
                        disabled={isPending}
                    >
                        {fullWidth ? <Trans>Revoke invite</Trans> : <Trans>Revoke</Trans>}
                    </Button>
                </ConfirmationDialog>
            </PermissionGuard>
        </div>
    );
}

/**
 * The invite card on an invited administrator's detail page.
 */
export function AdministratorInviteCard({
    administratorId,
    invite,
    enabled = true,
    onResent,
    onRevoked,
}: Readonly<{
    administratorId: string;
    invite: AdministratorInviteValue;
    enabled?: boolean;
    onResent?: () => void;
    onRevoked?: () => void;
}>) {
    const { formatDate } = useLocalFormat();
    const dateOptions: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
    const invitedBy = invite.invitedBy
        ? `${invite.invitedBy.firstName} ${invite.invitedBy.lastName}`.trim()
        : undefined;

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-end">
                <AdministratorStatusBadge invite={invite} enabled={enabled} />
            </div>
            <DescriptionList orientation="horizontal">
                <DescriptionListItem label={<Trans>Sent</Trans>}>
                    {formatDate(invite.invitedAt, dateOptions)}
                </DescriptionListItem>
                {invitedBy && (
                    <DescriptionListItem label={<Trans>Sent by</Trans>}>{invitedBy}</DescriptionListItem>
                )}
                <DescriptionListItem
                    label={invite.status === 'EXPIRED' ? <Trans>Expired</Trans> : <Trans>Expires</Trans>}
                >
                    {formatDate(invite.expiresAt, dateOptions)}
                </DescriptionListItem>
            </DescriptionList>
            <AdministratorInviteActions
                administratorId={administratorId}
                enabled={enabled}
                onResent={onResent}
                onRevoked={onRevoked}
                fullWidth
            />
            <p className="text-sm text-muted-foreground">
                <Trans>
                    The link only goes out by email. Resend sends a new one and cancels the old one. Revoke
                    deletes this administrator.
                </Trans>
            </p>
        </div>
    );
}

/**
 * Which ways of signing in the create form can offer, based on the configured admin
 * AuthenticationStrategies.
 *
 * Until the server config has loaded, only "Set a password now" is offered, as before invites existed.
 */
export function useAdministratorSignInOptions() {
    const serverConfig = useServerConfig();
    const strategies = serverConfig?.adminAuthenticationStrategies;
    if (!strategies) {
        return { canInvite: false, canSetPassword: true };
    }
    const canInvite = strategies.some(strategy => strategy.canInviteAdministrators);
    // Without a strategy which can invite, the form falls back to "Set a password now", as before
    // invites existed. Setups whose only strategy is a custom one can still create Administrators
    // in advance, for example to match them by email address on their first sign-in.
    const canSetPassword = !canInvite || strategies.some(strategy => strategy.name === 'native');
    return { canInvite, canSetPassword };
}
