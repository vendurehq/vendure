// Extends a command the way a 3.8 plugin did. v4 refuses the plugin rather than ignoring the extension.
module.exports = {
    id: '@vendure-e2e/removed-extensions-cli-plugin',
    extendCommands: [{ command: 'start', description: 'Never applied' }],
};
