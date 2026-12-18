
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

const selectedKeyword = keywordData.keywords.find(
  (item) => item.status === 'pending'
);

if (!selectedKeyword) {
  throw new Error('생성할 pending 키워드가 없습니다.');
}

const keyword = selectedKeyword.keyword.trim();

const supplementaryKeywords = (
  selectedKeyword.supplementary_keywords || []
).join(', ');

console.log(`선택된 키워드: ${keyword}`);


// 사용할 모델은 GitHub Actions 변수 OPENAI_MODEL로 변경 가능
const model = process.env.OPENAI_MODEL || 'gpt-4.1';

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

function cleanResponse(content) {
  let text = content.trim();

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
// 8. OpenAI API로 블로그 글 생성
// ─────────────────────────────────────────────

async function generateArticle(prompt) {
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

추가 작성 규칙:
1. 위 마스터 프롬프트의 SEO, GEO, AEO 작성 지침을 준수하세요.
2. 웹 검색을 사용해 최신 정보를 조사하고 사실을 검증하세요.
3. 확인되지 않은 사실, 통계, 출처, URL을 만들어내지 마세요.
4. 검색 결과를 그대로 복사하지 말고 독창적으로 재구성하세요.
5. 최종 결과는 게시 가능한 Markdown 본문으로 작성하세요.
6. 첫 줄에는 글 제목을 H1 형식으로 작성하세요.
7. 본문에는 적절한 H2, H3 제목과 목록을 활용하세요.
8. 별도의 설명이나 작업 과정 없이 완성된 글만 출력하세요.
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

function createPost(data) {
  const frontMatter = [
    '---',
    `title: ${yamlString(data.title)}`,
    `description: ${yamlString(data.description)}`,
    `author: ${yamlString(author)}`,
    `date: ${today} 00:00:00 +0900`,
    `categories:${yamlArray(categories)}`,
    `tags:${yamlArray(tags)}`,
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

  const slug = createSlug(title);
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
    markdown: `![${keyword} 대표 이미지]({{ site.baseurl }}/assets/img/posts/${imageFilename})`,
  };
}

// ─────────────────────────────────────────────
// 12. 전체 실행
// ─────────────────────────────────────────────

async function main() {
  console.log('AI 블로그 자동 생성 시작');

  const prompt = await loadPrompt();
  const generatedText = await generateArticle(prompt);
  const article = cleanResponse(generatedText);
  const featuredImage = await generateFeaturedImage(
    article.title,
    article.description
  );

  article.body = `${featuredImage.markdown}\n\n${article.body}`;

  const postContent = createPost(article);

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

