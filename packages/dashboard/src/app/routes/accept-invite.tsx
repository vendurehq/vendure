import { AcceptInviteForm } from '@/vdb/components/login/accept-invite-form.js';
import { LoginBranding } from '@/vdb/components/shared/powered-by-vendure.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { z } from '@/vdb/lib/zod.js';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/accept-invite')({
    validateSearch: z.object({
        token: z.string().optional().catch(undefined),
    }),
    component: AcceptInvitePage,
});

function AcceptInvitePage() {
    const auth = useAuth();
    const navigate = Route.useNavigate();
    const { token } = Route.useSearch();

    const onSuccess = (identifier: string, password: string) => {
        // Sign in from the sign-in page, as a normal sign-in does. It redirects to the Dashboard once
        // signed in, and shows the error if signing in fails, for example when none of the
        // administrator's roles give access to a channel. Signing in from this page would show it
        // again while it reloads every query, and the invite token no longer works by then.
        void navigate({ to: '/login', replace: true }).then(() => auth.login(identifier, password));
    };

    return (
        <div className="flex min-h-svh flex-col items-center justify-center p-6 md:p-10 bg-sidebar">
            <div className="w-full max-w-sm md:max-w-md">
                <AcceptInviteForm token={token} onSuccess={onSuccess} />
                <LoginBranding />
            </div>
        </div>
    );
}
