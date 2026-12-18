
export default {
  extends: ['@commitlint/config-conventional'],
  ignores: [
    // GitHub 웹 편집기 기본 커밋 메시지 제외
    (message) => {
      const subject = message.split('\n')[0].trim();

      return [
        'Fix GitHub Pages project URL and baseurl',
        'Update _config.yml',
        'Update .pages.yml (via Pages CMS)',
        'Generate links only to existing related posts',
        'Keep admin SEO ideas out of published articles',
        'Correct escaping in related link generation',
      ].includes(subject) || /^(Update|Create|Delete|Upload|Add|Rename) .+/.test(subject);
    },

    // Dependabot 자동 의존성 업데이트 커밋 제외
    (message) =>
      /^build\(deps(?:-dev)?\): bump the .+ group across \d+ director(?:y|ies)/.test(
        message.split('\n')[0].trim()
      ),
  ],
};
