import { graphql } from '@/vdb/graphql/graphql.js';

export const administratorItemFragment = graphql(`
    fragment AdministratorItem on Administrator {
        id
        createdAt
        updatedAt
        firstName
        lastName
        emailAddress
        invite {
            status
            invitedAt
            expiresAt
            invitedBy {
                id
                firstName
                lastName
            }
        }
        user {
            id
            identifier
            lastLogin
            roles {
                id
                createdAt
                updatedAt
                code
                description
                channels {
                    id
                    code
                }
            }
        }
    }
`);

export const administratorListDocument = graphql(
    `
        query AdministratorList($options: AdministratorListOptions) {
            administrators(options: $options) {
                items {
                    ...AdministratorItem
                }
                totalItems
            }
        }
    `,
    [administratorItemFragment],
);

export const administratorDetailDocument = graphql(
    `
        query AdministratorDetail($id: ID!) {
            administrator(id: $id) {
                ...AdministratorItem
                customFields
            }
        }
    `,
    [administratorItemFragment],
);

export const createAdministratorDocument = graphql(`
    mutation CreateAdministrator($input: CreateAdministratorInput!) {
        createAdministrator(input: $input) {
            id
            emailAddress
            invite {
                expiresAt
            }
        }
    }
`);

export const updateAdministratorDocument = graphql(`
    mutation UpdateAdministrator($input: UpdateAdministratorInput!) {
        updateAdministrator(input: $input) {
            id
        }
    }
`);

export const deleteAdministratorDocument = graphql(`
    mutation DeleteAdministrator($id: ID!) {
        deleteAdministrator(id: $id) {
            result
            message
        }
    }
`);

export const deleteAdministratorsDocument = graphql(`
    mutation DeleteAdministrators($ids: [ID!]!) {
        deleteAdministrators(ids: $ids) {
            result
            message
        }
    }
`);

export const resendAdministratorInviteDocument = graphql(`
    mutation ResendAdministratorInvite($administratorId: ID!) {
        resendAdministratorInvite(administratorId: $administratorId) {
            id
            emailAddress
            invite {
                status
                invitedAt
                expiresAt
            }
        }
    }
`);

export const revokeAdministratorInviteDocument = graphql(`
    mutation RevokeAdministratorInvite($administratorId: ID!) {
        revokeAdministratorInvite(administratorId: $administratorId) {
            result
            message
        }
    }
`);
