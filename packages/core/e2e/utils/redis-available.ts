/**
 * Checks if Redis is available at the specified host and port
 */
export async function isRedisAvailable(host: string, port: number): Promise<boolean> {
    try {
        const IORedis = await import('ioredis').then(m => m.default);
        const testClient = new IORedis.Redis({
            host,
            port,
            connectTimeout: 2000,
            lazyConnect: true,
            maxRetriesPerRequest: 1,
        });

        await testClient.ping();
        await testClient.quit();
        return true;
    } catch (error) {
        return false;
    }
}
