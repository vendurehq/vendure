import { LoginForm } from '@/vdb/components/login/login-form.js';
import { LoginBranding } from '@/vdb/components/shared/powered-by-vendure.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { getLoginRedirect } from '@/vdb/lib/login-redirect.js';
import { z } from '@/vdb/lib/zod.js';
import { createFileRoute, Navigate, redirect, useRouterState } from '@tanstack/react-router';

const fallback = '/' as const;

export const Route = createFileRoute('/login')({
    validateSearch: z.object({
        redirect: z.string().optional().catch(''),
    }),
    beforeLoad: ({ context, search }) => {
        if (context.auth.isAuthenticated) {
            throw redirect({ href: getLoginRedirect(search.redirect, window.location.origin) });
        }
    },
    component: LoginPage,
});

function LoginPage() {
    const auth = useAuth();
    const isLoading = useRouterState({ select: s => s.isLoading });
    const navigate = Route.useNavigate();
    const search = Route.useSearch();

    const onFormSubmit = (username: string, password: string) => {
        auth.login(username, password, () => {
            navigate({ href: getLoginRedirect(search.redirect, window.location.origin) });
        });
    };

    if (auth.isAuthenticated) {
        return <Navigate to={fallback} href={getLoginRedirect(search.redirect, window.location.origin)} />;
    }

    const isVerifying = isLoading || auth.status === 'verifying';

    return (
        <div className="flex min-h-svh flex-col items-center justify-center p-6 md:p-10 bg-sidebar">
            <div className="w-full max-w-sm md:max-w-md">
                <LoginForm
                    onFormSubmit={onFormSubmit}
                    isVerifying={isVerifying}
                    loginError={auth.authenticationError}
                />
                <LoginBranding />
            </div>
        </div>
    );
}
