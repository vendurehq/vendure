import { AppLayout } from '@/vdb/components/layout/app-layout.js';
import { AUTHENTICATED_ROUTE_PREFIX } from '@/vdb/constants.js';
import { useAuth } from '@/vdb/hooks/use-auth.js';
import { Trans } from '@lingui/react/macro';
import { createFileRoute, redirect, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';

// Must be a string literal to satisfy @tanstack/router-generator static analysis.
// Keep in sync with AUTHENTICATED_ROUTE_PREFIX in @/vdb/constants.js.
export const Route = createFileRoute('/_authenticated')({
    beforeLoad: ({ context, location }) => {
        if (!context.auth.isAuthenticated) {
            throw redirect({
                to: '/login',
                search: {
                    redirect: location.href,
                },
            });
        }
    },
    loader: () => ({
        breadcrumb: () => <Trans>Home</Trans>,
    }),
    component: AuthLayout,
});

function AuthLayout() {
    const navigate = useNavigate();
    const router = useRouter();
    const { isAuthenticated } = useAuth();
    const leaving = useRef(false);

    // When the session ends here, by a logout or otherwise, go to the login page once, after
    // the render. beforeLoad handles a visit while signed out, and keeps the page to return to.
    useEffect(() => {
        if (isAuthenticated) {
            leaving.current = false;
            return;
        }
        if (leaving.current) {
            return;
        }
        leaving.current = true;
        // The protected pages just left are cached with the former session's loader data. Drop
        // them, so that the next sign-in loads them again. Public pages keep their cache.
        void navigate({ to: '/login' }).then(() =>
            router.clearCache({ filter: match => isAuthenticatedRoute(match.routeId) }),
        );
    }, [isAuthenticated, navigate, router]);

    if (!isAuthenticated) {
        return null;
    }

    return <AppLayout />;
}

function isAuthenticatedRoute(routeId: string) {
    return routeId === AUTHENTICATED_ROUTE_PREFIX || routeId.startsWith(`${AUTHENTICATED_ROUTE_PREFIX}/`);
}
