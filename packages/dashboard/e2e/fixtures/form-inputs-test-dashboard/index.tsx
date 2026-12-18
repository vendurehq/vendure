import { defineDashboardExtension } from '@vendure/dashboard';

import { ActionBarTestPage } from './action-bar-test-page';
import { FormInputsTestPage } from './form-inputs-test-page';
import { StartingValuesDetailPage, StartingValuesTestPage } from './starting-values-test-page';

defineDashboardExtension({
    routes: [
        {
            path: '/action-bar-test',
            loader: () => ({ breadcrumb: 'Action bar test' }),
            component: () => <ActionBarTestPage />,
        },
        {
            path: '/form-inputs-test',
            component: () => <FormInputsTestPage />,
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
