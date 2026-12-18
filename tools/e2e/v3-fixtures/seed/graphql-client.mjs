/**
 * A GraphQL client for the Admin or Shop API of the v3 server, with bearer token sessions. Each
 * request may name a Channel token and a currency.
 */
export class GraphQLClient {
    constructor(url) {
        this.url = url;
        this.authToken = undefined;
        this.channelToken = undefined;
    }

    /** A client of the same API with no session, for another user. */
    fork() {
        return new GraphQLClient(this.url);
    }

    async query(document, variables = {}, { channelToken = this.channelToken, currencyCode } = {}) {
        const headers = { 'content-type': 'application/json' };
        if (this.authToken) {
            headers.authorization = `Bearer ${this.authToken}`;
        }
        if (channelToken) {
            headers['vendure-token'] = channelToken;
        }
        const url = currencyCode ? `${this.url}?currencyCode=${currencyCode}` : this.url;
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ query: document, variables }),
        });
        const token = response.headers.get('vendure-auth-token');
        if (token) {
            this.authToken = token;
        }
        const body = await response.json();
        if (body.errors?.length) {
            throw new Error(
                `GraphQL error: ${body.errors.map(e => e.message).join('; ')}\n${document}\n` +
                    JSON.stringify(variables),
            );
        }
        return body.data;
    }

    /**
     * Runs a mutation whose result is a union with ErrorResult, and throws on an ErrorResult.
     */
    async mutate(document, variables, options) {
        const data = await this.query(document, variables, options);
        for (const value of Object.values(data)) {
            if (value && typeof value === 'object' && 'errorCode' in value && value.errorCode) {
                throw new Error(
                    `${value.errorCode}: ${value.message}\n${document}\n${JSON.stringify(variables)}`,
                );
            }
        }
        return data;
    }

    async login(username, password) {
        this.authToken = undefined;
        await this.mutate(
            `mutation ($username: String!, $password: String!) {
                login(username: $username, password: $password) {
                    ... on CurrentUser { id }
                    ... on ErrorResult { errorCode message }
                }
            }`,
            { username, password },
        );
    }
}
