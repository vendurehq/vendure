import { createFileRoute, redirect } from '@tanstack/react-router';

// A Store has the id of its Channel, so an old Channel link leads to the Store's page.
export const Route = createFileRoute('/_authenticated/_channels/channels_/$id')({
    beforeLoad: ({ params }) => {
        throw redirect({ to: '/stores/$id', params: { id: params.id }, replace: true });
    },
});
