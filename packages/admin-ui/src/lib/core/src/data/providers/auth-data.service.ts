import * as Codegen from '../../common/generated-types';
import {
    ACCEPT_ADMINISTRATOR_INVITE,
    ATTEMPT_LOGIN,
    GET_ADMINISTRATOR_INVITE,
    GET_CURRENT_USER,
    LOG_OUT,
} from '../definitions/auth-definitions';

import { BaseDataService } from './base-data.service';

export class AuthDataService {
    constructor(private baseDataService: BaseDataService) {}

    currentUser() {
        return this.baseDataService.query<Codegen.GetCurrentUserQuery>(GET_CURRENT_USER);
    }

    attemptLogin(username: string, password: string, rememberMe: boolean) {
        return this.baseDataService.mutate<
            Codegen.AttemptLoginMutation,
            Codegen.AttemptLoginMutationVariables
        >(ATTEMPT_LOGIN, {
            username,
            password,
            rememberMe,
        });
    }

    /**
     * @since 3.9.0
     */
    getAdministratorInvite(token: string) {
        return this.baseDataService.query<
            Codegen.GetAdministratorInviteQuery,
            Codegen.GetAdministratorInviteQueryVariables
        >(GET_ADMINISTRATOR_INVITE, { token }, 'network-only');
    }

    /**
     * @since 3.9.0
     */
    acceptAdministratorInvite(token: string, password: string) {
        return this.baseDataService.mutate<
            Codegen.AcceptAdministratorInviteMutation,
            Codegen.AcceptAdministratorInviteMutationVariables
        >(ACCEPT_ADMINISTRATOR_INVITE, { token, password });
    }

    logOut() {
        return this.baseDataService.mutate<Codegen.LogOutMutation>(LOG_OUT);
    }
}
