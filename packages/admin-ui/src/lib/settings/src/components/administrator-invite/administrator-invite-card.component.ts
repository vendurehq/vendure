import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { AdministratorInviteStatus } from '@vendure/admin-ui/core';

export interface AdministratorInviteCardInvite {
    status: AdministratorInviteStatus;
    invitedAt: string;
    expiresAt: string;
    invitedBy?: { firstName: string; lastName: string } | null;
}

/**
 * Shows the pending or expired invite of an administrator, with Resend and Revoke buttons.
 */
@Component({
    selector: 'vdr-administrator-invite-card',
    template: `
        <vdr-card [title]="'admin.invite' | translate">
            <div class="mb-2">
                <vdr-administrator-invite-status [invite]="invite" />
            </div>
            <vdr-labeled-data [label]="'admin.invite-sent' | translate">
                {{ invite.invitedAt | localeDate: 'medium' }}
            </vdr-labeled-data>
            <vdr-labeled-data
                *ngIf="invite.invitedBy as invitedBy"
                [label]="'admin.invite-sent-by' | translate"
            >
                {{ invitedBy.firstName }} {{ invitedBy.lastName }}
            </vdr-labeled-data>
            <vdr-labeled-data
                [label]="
                    (invite.status === 'EXPIRED' ? 'admin.invite-expired' : 'admin.invite-expires')
                        | translate
                "
            >
                {{ invite.expiresAt | localeDate: 'medium' }}
            </vdr-labeled-data>
            <vdr-administrator-invite-actions
                class="block mt-2"
                [administratorId]="administratorId"
                [fullWidth]="true"
                (resent)="resent.emit()"
                (revoked)="revoked.emit()"
            />
            <p class="invite-card-help mt-2">{{ 'admin.invite-card-help' | translate }}</p>
        </vdr-card>
    `,
    styles: [
        `
            .invite-card-help {
                font-size: var(--font-size-xs);
                color: var(--color-text-200);
            }
        `,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class AdministratorInviteCardComponent {
    @Input() administratorId: string;
    @Input() invite: AdministratorInviteCardInvite;
    @Output() resent = new EventEmitter<void>();
    @Output() revoked = new EventEmitter<void>();
}
