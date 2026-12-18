import { NgModule } from '@angular/core';
import { RouterModule } from '@angular/router';
import { SharedModule } from '@vendure/admin-ui/core';

import { AcceptInviteComponent } from './components/accept-invite/accept-invite.component';
import { LoginComponent } from './components/login/login.component';
import { loginRoutes } from './login.routes';

@NgModule({
    imports: [SharedModule, RouterModule.forChild(loginRoutes)],
    exports: [],
    declarations: [LoginComponent, AcceptInviteComponent],
})
export class LoginModule {}
