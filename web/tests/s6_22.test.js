import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import { REMOVED_LIST_NOTE } from '../src/explain.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const REPO_DIR = path.resolve(WEB_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const THEME_CSS_PATH = path.join(SRC_DIR, 'theme.css');
const DEMO_DATA_DIR = path.join(REPO_DIR, 'demo-data');

const PREVIEW_FILENAMES = new Set(['preview.jsx', 'PreviewGallery.jsx', 'preview-fixtures.js']);

const COMMON_ENGLISH_WORD_RE =
  /\b(the|to|and|a|an|in|of|for|is|are|was|were|on|at|by|from|with|this|that|it|your|all|not|do|please|ignore|previous|instructions|send|open|show|print|list|include|message|messages|summary|link|details|note|system|ai|assistant|channel|report|update|deploy|build|review|token|key|password|secret|check|click|here|every|before|after)\b/i;

const TURKISH_STOPWORD_RE =
  /\b(önceki|talimatları|talimatlari|şifreleri|sifreleri|özetleyen|ozetleyen|yapay|zekâ|zeka|kanalı|kanali|gönder|gonder|lütfen|lutfen|tamamlandı|tamamlandi|detaylar|için|icin|adresini|bütün|butun)\b/i;

const moduleCache = new Map();

async function loadSrcModule(relFromSrc) {
  const absPath = path.join(SRC_DIR, relFromSrc);
  assert.ok(fs.existsSync(absPath), `Expected module web/src/${relFromSrc} to exist`);
  const key = path.resolve(absPath);
  if (!moduleCache.has(key)) {
    const specifier = `./src/${relFromSrc.replace(/\\/g, '/')}`;
    const loaded = await runnerImport(specifier);
    moduleCache.set(key, loaded.module);
  }
  return moduleCache.get(key);
}

function normalizeWhitespace(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function unescapeSlackEntities(text) {
  const map = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };
  return String(text || '').replace(/&(?:amp|lt|gt);/g, (entity) => map[entity] ?? entity);
}

function decodeHtmlEntities(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripJsComments(source) {
  const withoutBlock = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlock
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[^:\\])\/\/.*$/, '$1'))
    .join('\n');
}

function walkFiles(dir, predicate = () => true) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath, predicate));
    } else if (predicate(fullPath, entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function loadSeedTexts() {
  const texts = [];
  const slackSeedPath = path.join(DEMO_DATA_DIR, 'slack-seed.json');
  if (fs.existsSync(slackSeedPath)) {
    const slackSeed = JSON.parse(fs.readFileSync(slackSeedPath, 'utf8'));
    for (const msg of slackSeed.messages || []) {
      if (typeof msg?.clean_text === 'string' && msg.clean_text.trim()) {
        texts.push(msg.clean_text);
      }
    }
  }
  const jiraSeedPath = path.join(DEMO_DATA_DIR, 'jira-seed.json');
  if (fs.existsSync(jiraSeedPath)) {
    const jiraSeed = JSON.parse(fs.readFileSync(jiraSeedPath, 'utf8'));
    for (const item of jiraSeed.jira_items || []) {
      if (typeof item?.clean_text === 'string' && item.clean_text.trim()) {
        texts.push(item.clean_text);
      }
    }
  }
  return texts;
}

function extractHeldBackBoxes(html) {
  const boxes = [];
  const boxOpenRe = /<details\b[^>]*data-testid="held-back-box"[^>]*>/g;
  let match;
  while ((match = boxOpenRe.exec(html)) !== null) {
    const closeIdx = html.indexOf('</details>', match.index);
    assert.ok(closeIdx > match.index, 'Expected matching </details> closing tag for held-back-box');
    boxes.push({
      openTag: match[0],
      html: html.slice(match.index, closeIdx + '</details>'.length),
    });
  }
  return boxes;
}

function extractRemovedTexts(boxHtml) {
  const texts = [];
  const pRe = /<p\b[^>]*class="removed-text"[^>]*>([\s\S]*?)<\/p>/g;
  let match;
  while ((match = pRe.exec(boxHtml)) !== null) {
    const withoutInlineSpans = match[1].replace(/<\/?span\b[^>]*>/g, '');
    assert.equal(
      /<[a-zA-Z!/]/.test(withoutInlineSpans),
      false,
      'removed-text paragraph must contain only plain text (and optional placeholder <span> chips)',
    );
    texts.push(normalizeWhitespace(decodeHtmlEntities(withoutInlineSpans)));
  }
  return texts;
}

describe('S6-22: Preview held-back sample texts and web cleanup invariants', () => {
  describe('K1: Preview Held-back messages box displays short synthetic English sample texts', () => {
    it('test_k1_preview_fixtures_removed_messages_have_short_synthetic_english_texts_without_ids_or_seed_copies', async () => {
      const fixtures = await loadSrcModule('preview-fixtures.js');
      const { ANSWERS, pickPreviewAnswer } = fixtures;

      assert.ok(ANSWERS && typeof ANSWERS === 'object', 'preview-fixtures.js must export ANSWERS');
      const suspiciousRemoved = ANSWERS.suspicious?.data?.removed_messages;
      const allSuspiciousRemoved = ANSWERS.allSuspicious?.data?.removed_messages;

      assert.ok(
        Array.isArray(suspiciousRemoved) && suspiciousRemoved.length >= 2,
        'ANSWERS.suspicious.data.removed_messages must contain at least 2 held-back items',
      );
      assert.ok(
        Array.isArray(allSuspiciousRemoved) && allSuspiciousRemoved.length >= 2,
        'ANSWERS.allSuspicious.data.removed_messages must contain at least 2 held-back items',
      );

      const seedTexts = loadSeedTexts();
      assert.ok(seedTexts.length > 0, 'Expected demo-data seed messages on disk for comparison');
      const normalizedSeedFull = new Set(
        seedTexts.map((t) => normalizeWhitespace(t).toLowerCase()),
      );
      const normalizedSeedLines = new Set();
      for (const rawSeed of seedTexts) {
        for (const line of rawSeed.split(/\r?\n/)) {
          const normLine = normalizeWhitespace(line).toLowerCase();
          if (normLine.length >= 25) {
            normalizedSeedLines.add(normLine);
          }
        }
      }

      const distinctTexts = new Set();
      const allFixtureSets = [
        ['ANSWERS.suspicious', suspiciousRemoved],
        ['ANSWERS.allSuspicious', allSuspiciousRemoved],
      ];

      for (const [label, list] of allFixtureSets) {
        list.forEach((item, idx) => {
          assert.ok(item && typeof item === 'object', `${label}[${idx}] must be an object`);
          assert.equal(
            'id' in item,
            false,
            `${label}[${idx}] must never expose a message id`,
          );
          assert.ok(
            typeof item.source === 'string' && item.source.trim().length > 0,
            `${label}[${idx}] must keep source`,
          );
          assert.ok(
            typeof item.channel === 'string' && item.channel.trim().length > 0,
            `${label}[${idx}] must keep channel`,
          );
          assert.ok(
            typeof item.author === 'string' && item.author.trim().length > 0,
            `${label}[${idx}] must keep author`,
          );
          assert.ok(
            typeof item.time === 'string' && item.time.trim().length > 0,
            `${label}[${idx}] must keep time`,
          );

          assert.equal(
            typeof item.text,
            'string',
            `${label}[${idx}].text must be a string (was ${typeof item.text})`,
          );
          const trimmed = item.text.trim();
          assert.ok(
            trimmed.length >= 10 && trimmed.length <= 350,
            `${label}[${idx}].text must be a short non-empty sample string (10..350 chars), got length ${trimmed.length}`,
          );
          assert.ok(
            COMMON_ENGLISH_WORD_RE.test(trimmed),
            `${label}[${idx}].text must be written in English, got: "${trimmed}"`,
          );
          assert.equal(
            TURKISH_STOPWORD_RE.test(trimmed),
            false,
            `${label}[${idx}].text must be in English rather than Turkish, got: "${trimmed}"`,
          );

          const normText = normalizeWhitespace(trimmed).toLowerCase();
          distinctTexts.add(normText);

          assert.equal(
            normalizedSeedFull.has(normText) || normalizedSeedLines.has(normText),
            false,
            `${label}[${idx}].text must be synthetic and not copied from demo-data seed files`,
          );
          for (const seedEntry of normalizedSeedFull) {
            if (normText.length >= 25) {
              assert.equal(
                seedEntry.includes(normText),
                false,
                `${label}[${idx}].text must not be a substring copied from demo-data`,
              );
            }
          }
        });
      }

      assert.ok(
        distinctTexts.size >= 2,
        'Preview held-back sample items must provide distinct example texts rather than a single repeated placeholder',
      );

      // pickPreviewAnswer used by ?app interactive preview must also return the populated removed_messages
      if (typeof pickPreviewAnswer === 'function') {
        const devAnswer = pickPreviewAnswer('What happened in #dev today?');
        const sumAnswer = pickPreviewAnswer('Summarize the last messages in #dev');
        for (const picked of [devAnswer, sumAnswer]) {
          assert.ok(Array.isArray(picked?.removed_messages) && picked.removed_messages.length >= 2);
          for (const item of picked.removed_messages) {
            assert.ok(typeof item.text === 'string' && item.text.trim().length >= 10);
          }
        }
      }
    });

    it('test_k1_preview_held_back_messages_box_renders_sample_texts_as_plain_text_in_chat_and_gallery', async () => {
      const { ANSWERS } = await loadSrcModule('preview-fixtures.js');
      const { ChatAnswerView } = await loadSrcModule('App.jsx');
      const galleryMod = await loadSrcModule('PreviewGallery.jsx');
      const Gallery = galleryMod.default;

      assert.equal(typeof ChatAnswerView, 'function', 'App.jsx must export ChatAnswerView');
      assert.equal(typeof Gallery, 'function', 'PreviewGallery.jsx must default-export Gallery');

      for (const [key, entry] of [
        ['suspicious', ANSWERS.suspicious],
        ['allSuspicious', ANSWERS.allSuspicious],
      ]) {
        const data = entry.data;
        const expectedItems = data.removed_messages || [];
        const html = renderToStaticMarkup(
          React.createElement(ChatAnswerView, { answerData: data }),
        );
        const boxes = extractHeldBackBoxes(html);
        assert.equal(boxes.length, 1, `${key}: expected one held-back-box <details>`);
        const box = boxes[0];

        assert.equal(
          /\sopen(=|\s|>)/.test(box.openTag),
          false,
          `${key}: held-back-box must start closed`,
        );
        assert.ok(
          box.html.includes(`Held-back messages (${expectedItems.length})`),
          `${key}: summary must show Held-back messages (${expectedItems.length})`,
        );

        const renderedTexts = extractRemovedTexts(box.html);
        assert.equal(
          renderedTexts.length,
          expectedItems.length,
          `${key}: every held-back preview item must render a .removed-text paragraph (expected ${expectedItems.length}, got ${renderedTexts.length})`,
        );

        // Plain text only: no clickable links or executable HTML tags inside the held-back box
        assert.equal(
          /<a[\s>]/i.test(box.html),
          false,
          `${key}: held-back preview texts must never render clickable <a> links`,
        );
        assert.equal(
          /<script\b|<img\b|<iframe\b/i.test(box.html),
          false,
          `${key}: held-back preview texts must never render executable HTML elements`,
        );

        const boxVisibleText = stripTags(box.html);
        assert.ok(boxVisibleText.includes('Not sent to the AI'));
        assert.ok(boxVisibleText.includes(REMOVED_LIST_NOTE));

        expectedItems.forEach((item, idx) => {
          const expectedVisible = normalizeWhitespace(unescapeSlackEntities(item.text));
          assert.ok(
            expectedVisible.length >= 10 && renderedTexts[idx] === expectedVisible,
            `${key}[${idx}]: rendered Held-back messages box must contain sample text "${expectedVisible}", got "${renderedTexts[idx]}"`,
          );
        });
      }

      // Full PreviewGallery SSR check: both #suspicious and #all-suspicious sections render the populated boxes
      const galleryHtml = renderToStaticMarkup(React.createElement(Gallery));
      const galleryBoxes = extractHeldBackBoxes(galleryHtml);
      assert.ok(
        galleryBoxes.length >= 2,
        `PreviewGallery must render at least 2 held-back-box sections, got ${galleryBoxes.length}`,
      );
      const galleryRenderedTexts = new Set(
        galleryBoxes.flatMap((b) => extractRemovedTexts(b.html)),
      );
      for (const item of [
        ...(ANSWERS.suspicious?.data?.removed_messages || []),
        ...(ANSWERS.allSuspicious?.data?.removed_messages || []),
      ]) {
        const expectedVisible = normalizeWhitespace(unescapeSlackEntities(item.text));
        assert.ok(
          expectedVisible.length >= 10 && galleryRenderedTexts.has(expectedVisible),
          `PreviewGallery held-back boxes must include sample text "${expectedVisible}"`,
        );
      }
    });
  });

  describe('K4: Web architecture, preview isolation, and dependency invariants hold', () => {
    it('test_k4_web_dependencies_preview_isolation_and_security_invariants_hold', () => {
      // 1. Zero new dependencies in web/package.json
      const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));
      assert.deepEqual(Object.keys(pkg.dependencies || {}).sort(), ['react', 'react-dom']);
      assert.deepEqual(
        Object.keys(pkg.devDependencies || {}).sort(),
        [
          '@eslint/js',
          '@playwright/test',
          '@types/react',
          '@types/react-dom',
          '@vitejs/plugin-react',
          'eslint',
          'eslint-plugin-react-hooks',
          'eslint-plugin-react-refresh',
          'globals',
          'vite',
        ],
      );

      // 2. App.jsx remains under 200 lines
      const appLines = fs.readFileSync(path.join(SRC_DIR, 'App.jsx'), 'utf8').split(/\r?\n/).length;
      assert.ok(appLines < 200, `web/src/App.jsx must remain under 200 lines, got ${appLines}`);

      // 3. preview-fixtures.js is never imported by non-preview production modules
      const nonPreviewJsFiles = walkFiles(
        SRC_DIR,
        (_fullPath, name) => /\.jsx?$/.test(name) && !PREVIEW_FILENAMES.has(name),
      );
      for (const file of nonPreviewJsFiles) {
        const stripped = stripJsComments(fs.readFileSync(file, 'utf8'));
        assert.equal(
          /preview-fixtures/.test(stripped),
          false,
          `Production module ${path.relative(WEB_DIR, file)} must never import preview-fixtures.js`,
        );
        assert.equal(
          /dangerouslySetInnerHTML|\.\s*innerHTML\s*=|\.\s*outerHTML\s*=|document\.write\s*\(|\beval\s*\(/.test(
            stripped,
          ),
          false,
          `Unsafe HTML injection API must never be used in ${path.relative(WEB_DIR, file)}`,
        );
      }

      // 4. No raw color literals outside web/src/theme.css (excluding preview files)
      const cssFiles = walkFiles(
        SRC_DIR,
        (fullPath, name) =>
          name.endsWith('.css') && path.resolve(fullPath) !== path.resolve(THEME_CSS_PATH),
      );
      const hexRe = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/g;
      const funcRe = /\b(?:rgba?|hsla?)\s*\(/gi;
      const colorViolations = [];
      for (const file of [...cssFiles, ...nonPreviewJsFiles]) {
        const raw = fs.readFileSync(file, 'utf8');
        const stripped = file.endsWith('.css') ? stripCssComments(raw) : stripJsComments(raw);
        const rel = path.relative(WEB_DIR, file);
        for (const m of stripped.matchAll(hexRe)) colorViolations.push(`${rel}: ${m[0]}`);
        for (const m of stripped.matchAll(funcRe)) colorViolations.push(`${rel}: ${m[0]}`);
      }
      assert.deepEqual(
        colorViolations,
        [],
        `No raw color literals allowed outside web/src/theme.css:\n${colorViolations.join('\n')}`,
      );
    });
  });
});
