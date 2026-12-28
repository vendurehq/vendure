import { graphql } from '@/vdb/graphql/graphql.js';

export const homeStoreSummariesDocument = graphql(`
    query HomeStoreSummaries($input: DashboardStoreSummariesInput!) {
        dashboardStoreSummaries(input: $input) {
            store {
                id
                code
                defaultMarket {
                    currencyCode
                }
            }
            orderCount
            revenue {
                currencyCode
                totalWithTax
            }
        }
    }
`);
