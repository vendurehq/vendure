import { graphql } from '@/vdb/graphql/graphql.js';

export const globalSettingsDocument = graphql(`
    query GlobalSettings {
        globalSettings {
            id
            availableLanguages
            customFields
        }
    }
`);

export const updateGlobalSettingsDocument = graphql(`
    mutation UpdateGlobalSettings($input: UpdateGlobalSettingsInput!) {
        updateGlobalSettings(input: $input) {
            id
        }
    }
`);
