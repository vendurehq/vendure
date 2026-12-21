/** Lists the CLI plugins that are installed, in either list, with their status. */
export async function run() {
    const { listPlugins } = await import('./plugins.js');
    return { plugins: await listPlugins() };
}
