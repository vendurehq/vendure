import { Routes } from '@angular/router';

import { AcceptInviteComponent } from './components/accept-invite/accept-invite.component';
import { LoginComponent } from './components/login/login.component';
import { LoginGuard } from './providers/login.guard';

export const loginRoutes: Routes = [
    {
        path: '',
        component: LoginComponent,
        pathMatch: 'full',
        canActivate: [LoginGuard],
    },
    {
        path: 'accept-invite',
        component: AcceptInviteComponent,
    },
];
