import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
    AuthService,
    DataService,
    getAppConfig,
    LocalizationDirectionType,
    LocalizationService,
} from '@vendure/admin-ui/core';
import { lastValueFrom } from 'rxjs';

type InvitedAdministrator = { emailAddress: string; firstName: string; lastName: string };

/**
 * The page an invited administrator opens from the invite email. Looking the invite up does not
 * use the token up: only setting the password does, which also signs the administrator in.
 *
 * @since 3.9.0
 */
@Component({
    selector: 'vdr-accept-invite',
    templateUrl: './accept-invite.component.html',
    styleUrls: ['./accept-invite.component.scss'],
    standalone: false,
})
export class AcceptInviteComponent implements OnInit {
    direction$: LocalizationDirectionType;
    readonly brand = getAppConfig().brand;
    readonly hideVendureBranding = getAppConfig().hideVendureBranding;
    state: 'loading' | 'invalid' | 'ready' = 'loading';
    invite: InvitedAdministrator | undefined;
    password = '';
    confirmPassword = '';
    errorMessage: string | undefined;
    submitting = false;
    private token = '';

    constructor(
        private readonly route: ActivatedRoute,
        private readonly router: Router,
        private readonly dataService: DataService,
        private readonly authService: AuthService,
        private readonly localizationService: LocalizationService,
    ) {}

    ngOnInit() {
        this.direction$ = this.localizationService.direction$;
        this.token = this.route.snapshot.queryParamMap.get('token') ?? '';
        if (!this.token) {
            this.state = 'invalid';
            return;
        }
        lastValueFrom(this.dataService.auth.getAdministratorInvite(this.token).single$).then(
            ({ administratorInvite }) => {
                if (administratorInvite.__typename === 'InvitedAdministrator') {
                    this.invite = administratorInvite;
                    this.state = 'ready';
                } else {
                    this.state = 'invalid';
                }
            },
            () => (this.state = 'invalid'),
        );
    }

    get passwordsMismatch(): boolean {
        return !!this.confirmPassword && this.password !== this.confirmPassword;
    }

    get canSubmit(): boolean {
        return !this.submitting && !!this.password && this.password === this.confirmPassword;
    }

    accept() {
        if (!this.canSubmit) {
            return;
        }
        this.errorMessage = undefined;
        this.submitting = true;
        this.authService.acceptAdministratorInvite(this.token, this.password).subscribe({
            next: result => {
                this.submitting = false;
                switch (result.__typename) {
                    case 'CurrentUser':
                        this.router.navigateByUrl('/');
                        break;
                    case 'PasswordValidationError':
                        this.errorMessage = result.validationErrorMessage;
                        break;
                    default:
                        // The token was used, revoked or expired in the meantime.
                        this.state = 'invalid';
                }
            },
            error: () => {
                this.submitting = false;
                this.state = 'invalid';
            },
        });
    }
}
