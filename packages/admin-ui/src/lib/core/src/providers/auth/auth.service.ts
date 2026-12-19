import { Injectable } from '@angular/core';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { from, Observable, of } from 'rxjs';
import { catchError, map, mergeMap, switchMap, tap } from 'rxjs/operators';

import {
    AcceptAdministratorInviteMutation,
    AttemptLoginMutation,
    CurrentUserFragment,
} from '../../common/generated-types';
import { DataService } from '../../data/providers/data.service';
import { ServerConfigService } from '../../data/server-config';
import { LocalStorageService } from '../local-storage/local-storage.service';
import { PermissionsService } from '../permissions/permissions.service';
import { AlertsService } from '../alerts/alerts.service';

/**
 * This service handles logic relating to authentication of the current user.
 */
@Injectable({
    providedIn: 'root',
})
export class AuthService {
    constructor(
        private localStorageService: LocalStorageService,
        private dataService: DataService,
        private serverConfigService: ServerConfigService,
        private permissionsService: PermissionsService,
        private alertService: AlertsService,
    ) {}

    /**
     * Attempts to log in via the REST login endpoint and updates the app
     * state on success.
     */
    logIn(
        username: string,
        password: string,
        rememberMe: boolean,
    ): Observable<AttemptLoginMutation['login']> {
        return this.dataService.auth
            .attemptLogin(username, password, rememberMe)
            .pipe(switchMap(response => this.handleLoginResult(response.login)));
    }

    /**
     * Accepts an administrator invite by setting the password, and updates the app
     * state on success, because accepting the invite also signs the administrator in.
     *
     * @since 3.9.0
     */
    acceptAdministratorInvite(
        token: string,
        password: string,
    ): Observable<AcceptAdministratorInviteMutation['acceptAdministratorInvite']> {
        return this.dataService.auth
            .acceptAdministratorInvite(token, password)
            .pipe(switchMap(response => this.handleLoginResult(response.acceptAdministratorInvite)));
    }

    /**
     * Update the user status to being logged out.
     */
    logOut(): Observable<boolean> {
        return this.dataService.client.userStatus().single$.pipe(
            switchMap(status => {
                if (status.userStatus.isLoggedIn) {
                    return this.dataService.client
                        .logOut()
                        .pipe(mergeMap(() => this.dataService.auth.logOut()));
                } else {
                    return [];
                }
            }),
            tap(() => {
                this.alertService.clearAlerts();
            }),
            map(() => true),
        );
    }

    /**
     * Checks the app state to see if the user is already logged in,
     * and if not, attempts to validate any auth token found.
     */
    checkAuthenticatedStatus(): Observable<boolean> {
        return this.dataService.client.userStatus().single$.pipe(
            mergeMap(data => {
                if (!data.userStatus.isLoggedIn) {
                    return this.validateAuthToken();
                } else {
                    return of(true);
                }
            }),
        );
    }

    /**
     * Checks for an auth token and if found, attempts to validate
     * that token against the API.
     */
    validateAuthToken(): Observable<boolean> {
        return this.dataService.auth.currentUser().single$.pipe(
            mergeMap(({ me }) => {
                if (!me) {
                    return of(false) as any;
                }
                this.setChannelToken(me.channels);
                const activeChannel = this.getActiveChannel(me.channels);
                this.permissionsService.setCurrentUserPermissions(activeChannel.permissions);
                return this.dataService.administrator.getActiveAdministrator().single$.pipe(
                    switchMap(({ activeAdministrator }) => {
                        if (activeAdministrator) {
                            return this.dataService.client
                                .loginSuccess(
                                    activeAdministrator.id,
                                    `${activeAdministrator.firstName} ${activeAdministrator.lastName}`,
                                    activeChannel.id,
                                    me.channels,
                                )
                                .pipe(map(() => true));
                        } else {
                            return of(false);
                        }
                    }),
                );
            }),
            map(() => true),
            catchError(err => of(false)),
        );
    }

    private handleLoginResult<T extends { __typename?: string }>(result: T): Observable<T> {
        if (result.__typename !== 'CurrentUser') {
            return of(result);
        }
        const currentUser = result as unknown as CurrentUserFragment;
        this.setChannelToken(currentUser.channels);
        return from(this.serverConfigService.getServerConfig()).pipe(
            switchMap(() => {
                const activeChannel = this.getActiveChannel(currentUser.channels);
                this.permissionsService.setCurrentUserPermissions(activeChannel.permissions);
                return this.dataService.administrator.getActiveAdministrator().single$;
            }),
            switchMap(({ activeAdministrator }) => {
                if (!activeAdministrator) {
                    return of(result);
                }
                const activeChannel = this.getActiveChannel(currentUser.channels);
                return this.dataService.client
                    .loginSuccess(
                        activeAdministrator.id,
                        `${activeAdministrator.firstName} ${activeAdministrator.lastName}`,
                        activeChannel.id,
                        currentUser.channels,
                    )
                    .pipe(map(() => result));
            }),
        );
    }

    private getActiveChannel(userChannels: CurrentUserFragment['channels']) {
        const lastActiveChannelToken = this.localStorageService.get('activeChannelToken');
        if (lastActiveChannelToken) {
            const lastActiveChannel = userChannels.find(c => c.token === lastActiveChannelToken);
            if (lastActiveChannel) {
                return lastActiveChannel;
            }
        }
        const defaultChannel = userChannels.find(c => c.code === DEFAULT_CHANNEL_CODE);
        return defaultChannel || userChannels[0];
    }

    private setChannelToken(userChannels: CurrentUserFragment['channels']) {
        this.localStorageService.set('activeChannelToken', this.getActiveChannel(userChannels).token);
    }
}
