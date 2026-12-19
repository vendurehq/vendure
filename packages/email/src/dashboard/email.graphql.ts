import { graphql as dashboardGraphql, type ResultOf } from '@vendure/dashboard';
import type { initGraphQLTada } from 'gql.tada';

import type { introspection } from '../../codegen/generated/graphql-env.d.ts';

// The dashboard's `graphql` is typed against the core Admin API only. It parses a query the same
// way whatever schema it is typed with, so it is retyped here against the schema of this plugin
// (`bun run codegen:dashboard` writes it). A query that does not match the schema of
// src/api stops the dashboard code compiling.
const graphql = dashboardGraphql as unknown as ReturnType<
    typeof initGraphQLTada<{
        disableMasking: true;
        introspection: introspection;
        scalars: {
            DateTime: string;
            JSON: any;
            Money: number;
        };
    }>
>;

export const orderEmailsQuery = graphql(`
    query OrderEmails($orderId: ID!) {
        orderEmails(orderId: $orderId) {
            recipient
            emails {
                type
                label
                targets {
                    id
                    label
                    eligible
                    reason
                }
            }
        }
    }
`);

export const previewOrderEmailQuery = graphql(`
    query PreviewOrderEmail($input: OrderEmailInput!) {
        previewOrderEmail(input: $input) {
            recipient
            from
            subject
            html
            templateOrigin
        }
    }
`);

export const sendOrderEmailMutation = graphql(`
    mutation SendOrderEmail($input: SendOrderEmailInput!) {
        sendOrderEmail(input: $input) {
            success
            recipient
        }
    }
`);

export const emailOverviewQuery = graphql(`
    query EmailOverview {
        emailOverview {
            devMode
            emails {
                type
                label
                event
                hasSample
                canSendFromOrder
                templateOrigin
            }
        }
    }
`);

export const previewEmailQuery = graphql(`
    query PreviewEmail($input: EmailPreviewInput!) {
        previewEmail(input: $input) {
            type
            languageCode
            storeCode
            recipient
            from
            subject
            html
            text
            templateOrigin
            contentOrigins
            warnings
        }
    }
`);

export const emailOutboxQuery = graphql(`
    query EmailOutbox($limit: Int) {
        emailOutbox(limit: $limit) {
            id
            sentAt
            status
            type
            recipient
            subject
            languageCode
            templateOrigin
            error
            html
        }
    }
`);

export const emailContentQuery = graphql(`
    query EmailContent($type: String!, $languageCode: LanguageCode!, $scope: EmailContentScope!) {
        emailContent(type: $type, languageCode: $languageCode, scope: $scope) {
            type
            languageCode
            scope
            fields {
                name
                label
                multiline
                defaultValue
                value
                fallbackValue
            }
            variables {
                name
                label
            }
        }
    }
`);

export const updateEmailContentMutation = graphql(`
    mutation UpdateEmailContent($input: UpdateEmailContentInput!) {
        updateEmailContent(input: $input) {
            type
            languageCode
            scope
            fields {
                name
                label
                multiline
                defaultValue
                value
                fallbackValue
            }
            variables {
                name
                label
            }
        }
    }
`);

export type OrderEmailList = ResultOf<typeof orderEmailsQuery>;
export type OrderEmailTarget = OrderEmailList['orderEmails']['emails'][number]['targets'][number];
export type OrderEmailPreviewResult = ResultOf<typeof previewOrderEmailQuery>;
export type SendOrderEmailResult = ResultOf<typeof sendOrderEmailMutation>;
export type EmailOverviewResult = ResultOf<typeof emailOverviewQuery>;
export type EmailPreviewResult = ResultOf<typeof previewEmailQuery>;
export type EmailOutboxResult = ResultOf<typeof emailOutboxQuery>;
export const sendTestEmailMutation = graphql(`
    mutation SendTestEmail($input: SendTestEmailInput!) {
        sendTestEmail(input: $input) {
            recipient
        }
    }
`);

export type UpdateEmailContentResult = ResultOf<typeof updateEmailContentMutation>;
export type EmailContentData = ResultOf<typeof emailContentQuery>['emailContent'];
export type EmailContentScope = EmailContentData['scope'];
