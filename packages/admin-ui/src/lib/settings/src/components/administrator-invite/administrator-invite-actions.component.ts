import { Component, EventEmitter, Input, Output } from '@angular/core';
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker';
import { DataService, DeletionResult, ModalService, NotificationService } from '@vendure/admin-ui/core';
import { EMPTY } from 'rxjs';
import { finalize, switchMap } from 'rxjs/operators';

/**
 * Resend and Revoke buttons for an administrator with a pending or expired invite.
 */
@Component({
    selector: 'vdr-administrator-invite-actions',
    template: `
        <div class="invite-actions" [class.invite-actions-full-width]="fullWidth">
            <button
                *vdrIfPermissions="'CreateAdministrator'"
                type="button"
                [ngClass]="fullWidth ? 'btn btn-secondary' : 'button-small'"
                [disabled]="inProgress"
                (click)="resend()"
            >
                <clr-icon shape="envelope"></clr-icon>
                {{ (fullWidth ? 'admin.resend-invite' : 'admin.resend') | translate }}
            </button>
            <button
                *vdrIfPermissions="'DeleteAdministrator'"
                type="button"
                class="invite-revoke"
                [ngClass]="fullWidth ? 'btn' : 'button-small'"
                [disabled]="inProgress"
                (click)="revoke()"
            >
                <clr-icon shape="ban"></clr-icon>
                {{ (fullWidth ? 'admin.revoke-invite' : 'admin.revoke') | translate }}
            </button>
        </div>
    `,
    styles: [
        `
            .invite-actions {
                display: flex;
                align-items: center;
                gap: var(--space-unit);
            }
            .invite-actions-full-width {
                flex-direction: column;
                align-items: stretch;
            }
            .invite-actions-full-width .btn {
                margin: 0;
                justify-content: center;
            }
            .invite-revoke {
                color: var(--color-error-700);
            }
        `,
    ],
    standalone: false,
})
export class AdministratorInviteActionsComponent {
    @Input() administratorId: string;
    @Input() fullWidth = false;
    @Output() readonly resent = new EventEmitter<void>();
    @Output() readonly revoked = new EventEmitter<void>();
    inProgress = false;

    constructor(
        private readonly dataService: DataService,
        private readonly modalService: ModalService,
        private readonly notificationService: NotificationService,
    ) {}

    resend() {
        this.inProgress = true;
        this.dataService.administrator
            .resendAdministratorInvite(this.administratorId)
            .pipe(finalize(() => (this.inProgress = false)))
            .subscribe({
                next: ({ resendAdministratorInvite }) => {
                    this.notificationService.success(_('admin.notify-invite-resent'), {
                        emailAddress: resendAdministratorInvite.emailAddress,
                    });
                    this.resent.emit();
                },
                error: () => this.notificationService.error(_('admin.notify-invite-resend-error')),
            });
    }

    revoke() {
        this.modalService
            .dialog({
                title: _('admin.confirm-revoke-invite'),
                body: _('admin.confirm-revoke-invite-body'),
                buttons: [
                    { type: 'secondary', label: _('common.cancel') },
                    { type: 'danger', label: _('admin.revoke-invite'), returnValue: true },
                ],
            })
            .pipe(
                switchMap(confirmed => {
                    if (!confirmed) {
                        return EMPTY;
                    }
                    this.inProgress = true;
                    return this.dataService.administrator
                        .revokeAdministratorInvite(this.administratorId)
                        .pipe(finalize(() => (this.inProgress = false)));
                }),
            )
            .subscribe({
                next: ({ revokeAdministratorInvite }) => {
                    if (revokeAdministratorInvite.result === DeletionResult.DELETED) {
                        this.notificationService.success(_('admin.notify-invite-revoked'));
                        this.revoked.emit();
                    } else {
                        this.notificationService.error(revokeAdministratorInvite.message ?? '');
                    }
                },
                error: () => this.notificationService.error(_('admin.notify-invite-revoke-error')),
            });
    }
}
