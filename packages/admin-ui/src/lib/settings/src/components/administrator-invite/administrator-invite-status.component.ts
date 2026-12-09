import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { AdministratorInviteStatus } from '@vendure/admin-ui/core';

import { getInviteDaysLeft } from './administrator-invite-utils';

/**
 * Shows whether an administrator is active, or has a pending or expired invite.
 */
@Component({
    selector: 'vdr-administrator-invite-status',
    template: `
        <ng-container *ngIf="invite; else active">
            <vdr-chip *ngIf="invite.status === 'EXPIRED'; else pending" colorType="error">
                {{ 'admin.invite-status-expired' | translate }}
            </vdr-chip>
            <ng-template #pending>
                <vdr-chip colorType="warning">
                    {{ 'admin.invite-status-pending' | translate: { count: daysLeft } }}
                </vdr-chip>
            </ng-template>
        </ng-container>
        <ng-template #active>
            <vdr-chip colorType="success">{{ 'admin.invite-status-active' | translate }}</vdr-chip>
        </ng-template>
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class AdministratorInviteStatusComponent {
    @Input() invite: { status: AdministratorInviteStatus; expiresAt: string } | null | undefined;

    get daysLeft(): number {
        return this.invite ? getInviteDaysLeft(this.invite.expiresAt) : 0;
    }
}
