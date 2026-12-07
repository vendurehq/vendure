import { createFileRoute, redirect } from '@tanstack/react-router';

// The Channel pages are replaced by the Store, Market and SalesChannel pages. Old links lead to the Stores.
export const Route = createFileRoute('/_authenticated/_channels/channels')({
    beforeLoad: () => {
        throw redirect({ to: '/stores', replace: true });
    },
});
