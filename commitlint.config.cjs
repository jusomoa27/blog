module.exports = {
  extends: ['@commitlint/config-conventional'],
  ignores: [
    // Keep existing repository history intact while allowing these legacy messages.
    (message) => [
      'Fix GitHub Pages project URL and baseurl',
      'Update _config.yml',
      'Update .pages.yml (via Pages CMS)',
    ].includes(message.trim()),
  ],
};
