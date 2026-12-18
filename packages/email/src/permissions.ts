import { PermissionDefinition } from '@vendure/core';

/**
 * @description
 * Allows previewing emails. A preview renders an email from real data, such as the latest order of
 * a customer, so it shows that data. Reading and editing the text of an email need `ReadSettings`
 * and `UpdateSettings`, sending an order email needs `UpdateOrder`, previewing the emails of an
 * order also needs `ReadOrder`, and sending a test email also needs `UpdateSettings`.
 *
 * @docsCategory core plugins/Email
 * @since 4.0.0
 */
export const previewEmailPermission = new PermissionDefinition({
    name: 'PreviewEmail',
    description: 'Allows previewing emails, which renders them from real customer and order data',
});
