import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { mergeConfig, TransactionalConnection } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { defaultEmails } from '../src/emails';
import { EmailContentOverride } from '../src/entities/email-content-override.entity';
import { EmailPlugin } from '../src/plugin';

const PASSWORD = 'test-password';

const PREVIEW_EMAIL = gql`
    query PreviewEmail($input: EmailPreviewInput!) {
        previewEmail(input: $input) {
            type
            subject
        }
    }
`;

const PREVIEW_ORDER_EMAIL = gql`
    query PreviewOrderEmail($input: OrderEmailInput!) {
        previewOrderEmail(input: $input) {
            subject
        }
    }
`;

const EMAIL_CONTENT = gql`
    query EmailContent($type: String!, $languageCode: LanguageCode!, $scope: EmailContentScope!) {
        emailContent(type: $type, languageCode: $languageCode, scope: $scope) {
            fields {
                name
                value
            }
        }
    }
`;

const UPDATE_EMAIL_CONTENT = gql`
    mutation UpdateEmailContent($input: UpdateEmailContentInput!) {
        updateEmailContent(input: $input) {
            fields {
                name
                value
            }
        }
    }
`;

describe('@vendure/email', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [
                EmailPlugin.init({
                    emails: defaultEmails,
                    defaultFrom: 'shop@example.com',
                    transport: { type: 'none' },
                }),
            ],
        }),
    );

    beforeAll(async () => {
        await server.init({ initialData, customerCount: 1 });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    /** Creates an administrator with a global role of the given permissions, and logs in as it. */
    async function loginWithPermissions(code: string, permissions: string[]) {
        await adminClient.asSuperAdmin();
        const { createRole } = await adminClient.query(
            gql`
                mutation CreateRole($input: CreateRoleInput!) {
                    createRole(input: $input) {
                        id
                    }
                }
            `,
            { input: { code, description: code, permissions } },
        );
        const emailAddress = `${code}@example.com`;
        await adminClient.query(
            gql`
                mutation CreateAdministrator($input: CreateAdministratorInput!) {
                    createAdministrator(input: $input) {
                        id
                    }
                }
            `,
            {
                input: {
                    firstName: code,
                    lastName: 'Admin',
                    emailAddress,
                    password: PASSWORD,
                    roleAssignments: [{ roleId: createRole.id, scope: { kind: 'GLOBAL' } }],
                },
            },
        );
        await adminClient.asUserWithCredentials(emailAddress, PASSWORD);
    }

    async function errorOf(request: Promise<unknown>): Promise<string> {
        try {
            await request;
        } catch (e: any) {
            return String(e.message);
        }
        throw new Error('Expected the request to fail');
    }

    describe('the PreviewEmail permission', () => {
        const previewInput = { input: { type: 'admin-invite' } };

        afterAll(async () => {
            await adminClient.asSuperAdmin();
        });

        it('the SuperAdmin has it', async () => {
            await adminClient.asSuperAdmin();
            const { previewEmail } = await adminClient.query(PREVIEW_EMAIL, previewInput);
            expect(previewEmail.type).toBe('admin-invite');
        });

        it('previewEmail fails without it, even with the settings permissions', async () => {
            await loginWithPermissions('email-editor', ['ReadSettings', 'UpdateSettings']);
            expect(await errorOf(adminClient.query(PREVIEW_EMAIL, previewInput))).toMatch(
                /not currently authorized/,
            );
            // Reading the text of an email does not render it, so it needs no preview permission.
            const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                type: 'admin-invite',
                languageCode: 'en',
                scope: 'ALL_STORES',
            });
            expect(emailContent.fields.length).toBeGreaterThan(0);
        });

        it('previewEmail works with it', async () => {
            await loginWithPermissions('email-previewer', ['PreviewEmail']);
            const { previewEmail } = await adminClient.query(PREVIEW_EMAIL, previewInput);
            expect(previewEmail.type).toBe('admin-invite');
            expect(previewEmail.subject).toBeTruthy();
        });

        it('previewOrderEmail needs ReadOrder as well', async () => {
            await loginWithPermissions('email-previewer-no-orders', ['PreviewEmail']);
            const input = { input: { orderId: '1', type: 'order-confirmation', targetId: '1' } };
            expect(await errorOf(adminClient.query(PREVIEW_ORDER_EMAIL, input))).toMatch(
                /not currently authorized/,
            );
            await loginWithPermissions('order-reader', ['ReadOrder']);
            expect(await errorOf(adminClient.query(PREVIEW_ORDER_EMAIL, input))).toMatch(
                /not currently authorized/,
            );
        });
    });

    describe('the stored text of an email', () => {
        const type = 'password-reset';

        function rowsForAllStores() {
            return server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(EmailContentOverride)
                .find({ where: { type, languageCode: 'en' as any, scopeKey: 'all-stores' } });
        }

        it('concurrent saves for all Stores store one row with the text of each', async () => {
            await adminClient.asSuperAdmin();
            const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                type,
                languageCode: 'en',
                scope: 'ALL_STORES',
            });
            const names: string[] = emailContent.fields.map((f: { name: string }) => f.name);
            expect(names.length).toBeGreaterThan(1);

            await Promise.all(
                names.map(name =>
                    adminClient.query(UPDATE_EMAIL_CONTENT, {
                        input: {
                            type,
                            languageCode: 'en',
                            scope: 'ALL_STORES',
                            content: { [name]: `${name} text` },
                        },
                    }),
                ),
            );

            const rows = await rowsForAllStores();
            expect(rows).toHaveLength(1);
            expect(rows[0].storeId).toBeNull();
            expect(rows[0].content).toEqual(Object.fromEntries(names.map(name => [name, `${name} text`])));
        });

        it('removes the row when all its text is removed', async () => {
            const { emailContent } = await adminClient.query(EMAIL_CONTENT, {
                type,
                languageCode: 'en',
                scope: 'ALL_STORES',
            });
            const content = Object.fromEntries(
                emailContent.fields.map((f: { name: string }) => [f.name, '']),
            );
            await adminClient.query(UPDATE_EMAIL_CONTENT, {
                input: { type, languageCode: 'en', scope: 'ALL_STORES', content },
            });
            expect(await rowsForAllStores()).toHaveLength(0);
        });

        it('the database refuses a second row for all Stores', async () => {
            const repository = server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(EmailContentOverride);
            const row = () =>
                new EmailContentOverride({
                    type: 'unique-check',
                    languageCode: 'en' as any,
                    storeId: null,
                    scopeKey: 'all-stores',
                    content: { subject: 'x' },
                });
            await repository.save(row());
            await expect(repository.save(row())).rejects.toThrow();
        });
    });
});
