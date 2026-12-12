// Runs the built production strategy in a separate process for the Redis e2e suite.
const { RedisCacheStrategy } = require('../../dist/plugin/redis-cache-plugin/redis-cache-strategy');

const strategy = new RedisCacheStrategy(JSON.parse(process.argv[2]));
let reservation;

strategy
    .init()
    .then(() => {
        process.on('message', async ({ id, operation, key, value }) => {
            try {
                let accepted;
                switch (operation) {
                    case 'prepare':
                        reservation = await strategy.prepareWrite(key);
                        accepted = !!reservation;
                        break;
                    case 'publish':
                        if (!reservation) throw new Error('No reservation was prepared');
                        accepted = await reservation.set(value);
                        break;
                    case 'set':
                        await strategy.set(key, value);
                        break;
                    case 'delete':
                        await strategy.delete(key);
                        break;
                    default:
                        throw new Error(`Unknown operation: ${operation}`);
                }
                process.send({ id, accepted });
            } catch (error) {
                process.send({ id, error: error.stack || String(error) });
            }
        });
        process.send({ id: 0 });
    })
    .catch(error => {
        process.send({ id: 0, error: error.stack || String(error) });
        process.exitCode = 1;
    });
