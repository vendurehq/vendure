// A package whose kind of config lists plugins in `defineShopExtension({ id, plugins })` calls,
// as a Cloud Config does. It declares no commands, only where `vendure add plugin` adds a plugin.
export const commands = [];

export const pluginLists = [
    {
        function: 'defineShopExtension',
        modules: ['@vendure-e2e/plugin-list-cli-plugin'],
        property: 'plugins',
        idProperty: 'id',
        defaultId: 'store',
    },
];
