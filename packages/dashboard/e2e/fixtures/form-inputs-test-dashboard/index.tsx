import { defineDashboardExtension } from '@vendure/dashboard';

import { FormInputsTestPage } from './form-inputs-test-page';
import { StartingValuesDetailPage, StartingValuesTestPage } from './starting-values-test-page';
import { StorePage } from './store-page';

defineDashboardExtension({
    routes: [
        {
            path: '/form-inputs-test',
            component: () => <FormInputsTestPage />,
        },
        {
            path: '/store-page-test',
            loader: () => ({ breadcrumb: 'Store page' }),
            component: route => <StorePage route={route} />,
        },
        {
            path: '/starting-values-test/$preset/$id',
            component: route => <StartingValuesTestPage route={route} />,
        },
        {
            path: '/starting-values-detail-page-test/$preset/$id',
            component: route => <StartingValuesDetailPage route={route} />,
        },
    ],
});
