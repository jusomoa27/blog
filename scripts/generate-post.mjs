
import OpenAI from 'openai';
import fs from 'node:fs/promises';
import path from 'node:path';

// ─────────────────────────────────────────────
// 1. 환경 변수 확인
// ─────────────────────────────────────────────

const apiKey = process.env.OPENAI_API_KEY;

const KEYWORDS_PATH = path.join(process.cwd(), 'keywords.json');

if (!apiKey) {
  throw new Error('OPENAI_API_KEY가 설정되지 않았습니다.');
}

const keywordData = JSON.parse(
  await fs.readFile(KEYWORDS_PATH, 'utf8')
);

// keywords.json은 배열 형식과 { "keywords": [...] } 형식을 모두 지원합니다.
const keywordList = Array.isArray(keywordData)
  ? keywordData
  : keywordData.keywords;

if (!Array.isArray(keywordList)) {
  throw new Error('keywords.json은 JSON 배열 또는 { "keywords": [] } 형식이어야 합니다.');
}

// status가 없거나 pending인 첫 번째 항목을 선택합니다.
const selectedKeyword = keywordList.find(
  (item) => item.status === 'pending' || !item.status
);

if (!selectedKeyword) {
  throw new Error('생성할 키워드가 없습니다. 모든 키워드가 completed 상태인지 확인하세요.');
}

if (!selectedKeyword.keyword || typeof selectedKeyword.keyword !== 'string') {
  throw new Error('선택된 키워드에 keyword 문자열이 없습니다.');
}

const keyword = selectedKeyword.keyword.trim();

const SITE_INFO_PATH = path.join(process.cwd(), 'site-info.json');
const siteInfo = JSON.parse(await fs.readFile(SITE_INFO_PATH, 'utf8'));
const ownedWebsiteHosts = (siteInfo.websites || [])
  .filter((site) => site.role === 'user_owned_site')
  .map((site) => { try { return new URL(site.url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } })
  .filter(Boolean);

function isOwnedWebsiteUrl(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return ownedWebsiteHosts.some((domain) => host === domain || host.endsWith('.' + domain));
  } catch { return false; }
}

const ownedWebsiteContext = (siteInfo.websites || [])
  .filter((site) => site.use_when_relevant)
  .map((site) => `- ${site.name}: ${site.url} | 관련 주제: ${(site.topics || []).join(', ')} | 설명: ${site.description}`)
  .join('\n');

const supplementaryKeywords = (
  selectedKeyword.supplementary_keywords || []
).join(', ');

console.log(`선택된 키워드: ${keyword}`);


// 사용할 모델은 GitHub Actions 변수 OPENAI_MODEL로 변경 가능
const model = process.env.OPENAI_MODEL || 'gpt-6.2-sol';

// ─────────────────────────────────────────────
// 2. OpenAI 클라이언트
// ─────────────────────────────────────────────

const client = new OpenAI({
  apiKey,
});

// ─────────────────────────────────────────────
// 3. 기본 설정
// ─────────────────────────────────────────────

const ROOT_DIR = process.cwd();
const PROMPT_PATH = path.join(ROOT_DIR, 'prompts', 'seo-article.md');
const POSTS_DIR = path.join(ROOT_DIR, '_posts');
const BASEURL = '/blog';
async function findRelatedPosts() {
  const files = (await fs.readdir(POSTS_DIR)).filter((name) => name.endsWith('.md'));
  const terms = new Set([keyword, ...supplementaryKeywords.split(','), ...categories].flatMap((v) => String(v).toLowerCase().split(/[^\\p{L}\\p{N}]+/u)).filter((v) => v.length >= 2));
  const candidates = [];
  for (const filename of files) {
    const raw = await fs.readFile(path.join(POSTS_DIR, filename), 'utf8');
    const fm = raw.match(/^---\\s*\\n([\\s\\S]*?)\\n---/); if (!fm) continue;
    const front = fm[1]; const title = (front.match(/^title:\\s*[\"']?(.+?)[\"']?\\s*$/m) || [])[1]; if (!title) continue;
    const getList = (key) => { const section = front.match(new RegExp('^' + key + ':\\\\s*\\\\n((?:\\\\s+-.*\\\\n?)*)', 'm')); return section ? [...section[1].matchAll(/^\\s+-\\s+[\"']?(.+?)[\"']?\\s*$/gm)].map((m) => m[1].toLowerCase()) : []; };
    const tags = getList('tags'), cats = getList('categories');
    const score = tags.reduce((n, tag) => n + (tag.split(/[^\\p{L}\\p{N}]+/u).some((w) => w.length >= 2 && terms.has(w)) ? 2 : 0), 0) + (cats.some((cat) => terms.has(cat)) ? 1 : 0);
    if (score > 0) { const slug = filename.replace(/^\\d{4}-\\d{2}-\\d{2}-/, '').replace(/\\.md$/, ''); candidates.push({ title: title.replace(/^[\"']|[\"']$/g, ''), url: BASEURL + '/posts/' + slug + '/', score }); }
  }
  return candidates.sort((x, y) => y.score - x.score).slice(0, 3);
}
function appendRelatedLinks(markdown, posts) { if (!posts.length) return markdown; const links = posts.map((post) => '- [' + post.title + '](' + post.url + ')').join('\\n'); return markdown.trim() + '\\n\\n## 함께 읽으면 좋은 글\\n\\n' + links + '\\n'; }

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
}).format(new Date());

const author = process.env.POST_AUTHOR || '주소월드';

const categories = [selectedKeyword.category || '정보'];

const tags = [
  keyword,
  ...supplementaryKeywords
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
].filter(Boolean);

// ─────────────────────────────────────────────
// 4. 프롬프트 파일 읽기
// ─────────────────────────────────────────────

async function loadPrompt() {
  try {
    let prompt = await fs.readFile(PROMPT_PATH, 'utf8');

    // 프롬프트에 치환용 변수가 있다면 적용
    prompt = prompt
      .replaceAll('{{KEYWORD}}', keyword)
      .replaceAll('{{MAIN_KEYWORD}}', keyword)
      .replaceAll('{{SUPPLEMENTARY_KEYWORDS}}', supplementaryKeywords)
      .replaceAll('{{DATE}}', today);

    return prompt;
  } catch (error) {
    throw new Error(
      `SEO 프롬프트 파일을 읽을 수 없습니다: ${PROMPT_PATH}\n${error.message}`
    );
  }
}

// ─────────────────────────────────────────────
// 5. 파일명용 slug 생성
// ─────────────────────────────────────────────

function createSlug(value) {
  const slug = value
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);

  return slug || `post-${Date.now()}`;
}

// ─────────────────────────────────────────────
// 6. YAML 문자열 처리
// ─────────────────────────────────────────────

function yamlString(value) {
  return JSON.stringify(String(value ?? '').trim());
}

function yamlArray(values) {
  if (!values.length) return '[]';

  return `\n${values
    .map((value) => `  - ${yamlString(value)}`)
    .join('\n')}`;
}

// ─────────────────────────────────────────────
// 7. AI 응답에서 본문과 제목 추출
// ─────────────────────────────────────────────

function removeEmbeddedImages(markdown) {
  let cleaned = markdown;

  // 대표 이미지는 Front Matter의 image.path로만 출력합니다.
  // AI가 본문에 Markdown/HTML 이미지나 figure를 생성해도 제거합니다.
  cleaned = cleaned.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  cleaned = cleaned.replace(/!\[[^\]]*\]\[[^\]]*\]/g, '');
  cleaned = cleaned.replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi, '');
  cleaned = cleaned.replace(/<figure\b[^>]*>(?=[\s\S]*?<img\b)[\s\S]*?<\/figure>/gi, '');
  cleaned = cleaned.replace(/<img\b[^>]*>/gi, '');

  return cleaned.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function removeAdminSeoSections(markdown) {
  const pattern = /^#{1,3}\\s*(?:게시 관리자용 SEO 정보|SEO 메타 정보|SEO 정보|이미지 SEO 정보|관련 후속 콘텐츠 주제\\s*5개|내부 링크 전략)\\s*#*\\s*$/im;
  const match = pattern.exec(markdown);
  return match ? markdown.slice(0, match.index).trim() : markdown;
}

function cleanResponse(content) {
  let text = content.trim();

  // 본문에 삽입된 이미지를 제거해 대표 이미지 한 장만 사용
  text = removeEmbeddedImages(text);
  text = removeAdminSeoSections(text);

  // Markdown 코드 펜스 제거
  text = text
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  // AI가 Front Matter를 생성한 경우 제거하고
  // 스크립트에서 일관된 형식으로 다시 생성
  if (text.startsWith('---')) {
    const match = text.match(/^---\s*\n[\s\S]*?\n---\s*\n?/);

    if (match) {
      text = text.slice(match[0].length).trim();
    }
  }

  // 게시 전 허용 목록에 없는 비공식 외부 링크를 강제로 제거
  text = removeUnofficialLinks(text);

  const heading = text.match(/^#\s+(.+)$/m);

  const title = heading
    ? heading[1].trim()
    : keyword;

  // 본문 첫 번째 H1은 Front Matter 제목과 중복되므로 제거
  if (heading) {
    text = text.replace(/^#\s+.+\n?/m, '').trim();
  }

  // 첫 번째 일반 문단을 description으로 사용
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((item) => item.trim())
    .filter((item) => item && !item.startsWith('#'));

  let description = paragraphs[0] || `${keyword}에 대한 주요 정보와 활용 방법을 정리했습니다.`;

  description = description
    .replace(/[*_`#>\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);

  if (!text) {
    throw new Error('AI가 빈 콘텐츠를 반환했습니다.');
  }

  return {
    title,
    description,
    body: text,
  };
}

// ─────────────────────────────────────────────
// ─────────────────────────────────────────────
// 공식 출처 도메인 필터
// 허용 목록에 없는 외부 링크는 게시 전에 링크를 제거하고 문구만 남긴다.
// ─────────────────────────────────────────────

const OFFICIAL_SOURCE_DOMAINS = [
  'korea.kr', 'gov.kr', 'law.go.kr', 'mois.go.kr', 'police.go.kr',
  'boho.or.kr', 'kcopa.or.kr', 'koreafilm.or.kr',
  'kbs.co.kr', 'sbs.co.kr', 'imbc.com',
  'support.google.com', 'iana.org', 'europa.eu', 'who.int',
];

function isOfficialSourceUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');

    if (
      host === 'go.kr' || host.endsWith('.go.kr') ||
      host === 'gov' || host.endsWith('.gov') ||
      host.endsWith('.gov.uk') || host.endsWith('.gov.au') ||
      host.endsWith('.gc.ca') || host.endsWith('.europa.eu') ||
      host.endsWith('.int')
    ) return true;

    return OFFICIAL_SOURCE_DOMAINS.some(
      (domain) => host === domain || host.endsWith('.' + domain)
    );
  } catch {
    return false;
  }
}

function removeUnofficialLinks(markdown) {
  // 등록된 자체 운영 사이트 링크는 유지하되 공식 출처로 취급하지 않는다.
  let cleaned = markdown;

  cleaned = cleaned.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)(?:\s+[^)]*)?\)/g,
    (match, label, url) => (isOfficialSourceUrl(url) || isOwnedWebsiteUrl(url)) ? match : label
  );

  cleaned = cleaned.replace(
    /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (match, url, label) => (isOfficialSourceUrl(url) || isOwnedWebsiteUrl(url)) ? match : label.replace(/<[^>]+>/g, '')
  );

  cleaned = cleaned.replace(
    /https?:\/\/[^\s<>)]+/g,
    (url) => (isOfficialSourceUrl(url) || isOwnedWebsiteUrl(url)) ? url : ''
  );

  return cleaned.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
}

// 8. OpenAI API로 블로그 글 생성
// ─────────────────────────────────────────────

async function generateArticle(prompt, relatedPosts) {
  console.log(`키워드: ${keyword}`);
  console.log(`모델: ${model}`);
  console.log('SEO 프롬프트를 OpenAI API로 전달합니다.');

  const input = `
다음은 블로그 글 작성에 사용할 마스터 프롬프트입니다.

${prompt}

────────────────────────────────────
이번 글의 실제 작성 조건
────────────────────────────────────

메인 키워드: ${keyword}
보조 키워드: ${supplementaryKeywords || '메인 키워드와 관련된 검색어를 직접 선정'}
작성일: ${today}
작성 언어: 한국어

사용자가 직접 운영한다고 등록한 사이트:
${ownedWebsiteContext || '등록된 사이트 없음'}

현재 실제 발행된 내부링크 후보:
${relatedPosts.length ? relatedPosts.map((post) => '- ' + post.title + ' | ' + post.url).join('\n') : '관련 게시글 없음'}

자체 사이트 활용 규칙:
- 위 사이트는 글의 주제와 직접 관련 있을 때만 소개하고 링크하세요.
- 자체 사이트 링크는 운영자 사이트 안내이며, 독립적인 제3자 출처나 정부·기관의 공식 근거가 아닙니다.
- 모든 글에 링크를 강제로 넣지 말고, 관련성이 없으면 전혀 언급하지 마세요.
- 사이트 기능·콘텐츠·운영 정책·합법성은 확인된 정보가 없으면 추측하지 마세요.
- 사실 검증을 위한 외부 인용은 별도로 공식 1차 출처만 사용하세요.

추가 작성 규칙:
1. 위 마스터 프롬프트의 SEO, GEO, AEO 작성 지침을 준수하세요.
2. 웹 검색을 사용해 최신 정보를 조사하고 사실을 검증하세요.
3. 확인되지 않은 사실, 통계, 출처, URL을 만들어내지 마세요.
4. 검색 결과를 그대로 복사하지 말고 독창적으로 재구성하세요.
5. 본문과 참고자료의 링크는 해당 사실을 직접 발표하거나 관리하는 정부기관, 공공기관, 법령 원문, 공식 서비스 운영사·개발사·리그·협회 등 공식 1차 웹사이트만 사용하세요. 개인 블로그, 커뮤니티, Reddit, Quora, 포럼, 주소모음 사이트, 제휴·홍보 페이지, 일반 언론 기사, 비공식 위키에는 링크하지 마세요.
6. 공식 출처를 찾지 못한 주장은 링크를 붙이지 말고 검증 한계를 설명하거나 삭제하세요. URL을 추측하거나 만들어내지 마세요.
7. 최종 결과는 게시 가능한 Markdown 본문으로 작성하세요.
6. 첫 줄에는 글 제목을 H1 형식으로 작성하세요.
7. 본문에는 적절한 H2, H3 제목과 목록을 활용하세요.
8. 제공된 내부링크 후보 중 현재 문맥과 직접 관련 있는 기존 글만 자연스럽게 연결하세요. URL은 변경하거나 추측하지 마세요.
9. 관련 후보가 없으면 링크를 억지로 넣지 마세요. 미발행 주제를 실제 링크처럼 제시하지 마세요.
10. 후속 콘텐츠 주제 5개, SEO 메타 정보, 이미지 SEO 정보 등 관리자 전용 데이터는 게시용 본문에 출력하지 마세요.
11. 별도의 설명이나 작업 과정 없이 완성된 게시용 글만 출력하세요.
`;

  const response = await client.responses.create({
    model,
    tools: [
      {
        type: 'web_search',
      },
    ],
    input,
  });

  const content = response.output_text;

  if (!content || !content.trim()) {
    throw new Error('OpenAI API에서 글 내용을 받지 못했습니다.');
  }

  return content;
}

// ─────────────────────────────────────────────
// 9. Jekyll Front Matter 생성
// ─────────────────────────────────────────────

function createPost(data, featuredImage) {
  const frontMatter = [
    '---',
    `title: ${yamlString(data.title)}`,
    `description: ${yamlString(data.description)}`,
    `author: ${yamlString(author)}`,
    `date: ${today} 00:00:00 +0900`,
    `categories:${yamlArray(categories)}`,
    `tags:${yamlArray(tags)}`,
    'image:',
    `  path: ${yamlString(`/assets/img/posts/${featuredImage.filename}`)}`,
    `  alt: ${yamlString(`${data.title} 대표 이미지`)}`,
    'sitemap: true',
    '---',
  ].join('\n');

  return `${frontMatter}\n\n${data.body}\n`;
}

// ─────────────────────────────────────────────
// 10. _posts 폴더에 파일 저장
// ─────────────────────────────────────────────

async function savePost(content, title) {
  await fs.mkdir(POSTS_DIR, {
    recursive: true,
  });

  // keywords.json에 지정된 slug를 우선 사용해 파일명과 URL을 일정하게 유지합니다.
  const slug = selectedKeyword.slug
    ? createSlug(selectedKeyword.slug)
    : createSlug(title);
  const filename = `${today}-${slug}.md`;
  const filePath = path.join(POSTS_DIR, filename);

  try {
    await fs.access(filePath);

    throw new Error(
      `같은 이름의 게시글이 이미 존재합니다: ${filename}`
    );
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }

  await fs.writeFile(filePath, content, 'utf8');

  console.log('');
  console.log('블로그 글 생성 완료!');
  console.log(`파일: _posts/${filename}`);
  console.log(`제목: ${title}`);

  return filePath;
}

// ─────────────────────────────────────────────
// 11. 대표 이미지 자동 생성
// ─────────────────────────────────────────────

async function generateFeaturedImage(title, description) {
  const imageDir = path.join(ROOT_DIR, 'assets', 'img', 'posts');
  await fs.mkdir(imageDir, { recursive: true });

  const imageSlug = createSlug(title);
  const imageFilename = `${today}-${imageSlug}.webp`;
  const imagePath = path.join(imageDir, imageFilename);

  console.log('블로그 대표 이미지 생성 중...');

  const result = await client.images.generate({
    model: 'gpt-image-2.6-flare',
    prompt: `Create a professional blog featured image about: ${keyword}.
Context: ${description}
Visual direction: editorial-quality, realistic and informative, clear central subject, balanced composition, polished lighting, visually engaging, suitable for a Korean informational blog.
Do not include any text, letters, logos, watermarks, UI screenshots, or brand marks.
Wide landscape composition, 3:2 aspect ratio.`,
    size: '1536x1024',
    quality: 'medium',
    output_format: 'webp',
  });

  const imageBase64 = result.data?.[0]?.b64_json;

  if (!imageBase64) {
    throw new Error('이미지 생성 결과를 받지 못했습니다.');
  }

  await fs.writeFile(imagePath, Buffer.from(imageBase64, 'base64'));

  console.log(`대표 이미지 저장 완료: assets/img/posts/${imageFilename}`);

  return {
    filename: imageFilename,
    markdown: `![${keyword} 대표 이미지](/assets/img/posts/${imageFilename})`,
  };
}

// ─────────────────────────────────────────────
// 12. 전체 실행
// ─────────────────────────────────────────────

async function main() {
  console.log('AI 블로그 자동 생성 시작');

  const prompt = await loadPrompt();
  const relatedPosts = await findRelatedPosts();
  console.log('실제 발행된 관련 내부링크 후보: ' + relatedPosts.length + '개');
  const generatedText = await generateArticle(prompt, relatedPosts);
  const article = cleanResponse(generatedText);
  article.body = appendRelatedLinks(article.body, relatedPosts);
  const featuredImage = await generateFeaturedImage(
    article.title,
    article.description
  );

  // 대표 이미지는 Front Matter의 image.path에서만 출력합니다.
  // 본문에 같은 이미지를 다시 삽입하면 게시글 상단에 중복 표시됩니다.

  const postContent = createPost(article, featuredImage);

  await savePost(postContent, article.title);

  selectedKeyword.status = 'completed';

  await fs.writeFile(
    KEYWORDS_PATH,
    JSON.stringify(keywordData, null, 2) + '\n',
    'utf8'
  );

  console.log(`키워드 완료 처리: ${keyword}`);
  console.log('모든 작업이 정상적으로 완료되었습니다.');
}

main().catch((error) => {
  console.error('블로그 생성 실패:', error.message);
  process.exit(1);
});

