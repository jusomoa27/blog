module.exports = {
  extends: ['@commitlint/config-conventional'],
  ignores: [
    // Preserve existing history and ignore GitHub web-editor default commit subjects.
    (message) => {
      const subject = message.split('\n')[0].trim();

      return [
        'Fix GitHub Pages project URL and baseurl',
        'Update _config.yml',
        'Update .pages.yml (via Pages CMS)',
      ].includes(subject) || /^(Update|Create|Delete|Upload|Add|Rename) .+/.test(subject);
    },
  ],
};
