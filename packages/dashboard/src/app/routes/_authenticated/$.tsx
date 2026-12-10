import { ErrorPage } from '@/vdb/components/shared/error-page.js';
import { createFileRoute } from '@tanstack/react-router';

// The catch-all for a path that no route matches. As a child of `_authenticated`, it keeps the
// app shell, and a signed-out user goes to the sign-in page first.
export const Route = createFileRoute('/_authenticated/$')({
    component: () => <ErrorPage kind="not-found" />,
});
