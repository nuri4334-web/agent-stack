import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

import { GATEWAY_STEPS, stepFriendly } from '../src/explain.js';
import * as stepsMod from '../src/steps.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(TESTS_DIR, '..');
const SRC_DIR = path.join(WEB_DIR, 'src');
const INDEX_CSS_PATH = path.join(SRC_DIR, 'index.css');
const THEME_CSS_PATH = path.join(SRC_DIR, 'theme.css');
const STEPS_JS_PATH = path.join(SRC_DIR, 'steps.js');
const STEP_TRACK_PATH = path.join(SRC_DIR, 'components', 'StepTrack.jsx');
const SECURITY_EXPLAIN_PATH = path.join(SRC_DIR, 'SecurityExplain.jsx');
const API_JS_PATH = path.join(SRC_DIR, 'api.js');
const CHAT_PAGE_PATH = path.join(SRC_DIR, 'pages', 'Chat.jsx');
const PACKAGE_JSON_PATH = path.join(WEB_DIR, 'package.json');

const EXPECTED_WAITING_STEPS = GATEWAY_STEPS.slice(0, 5);
const POST_AI_STEPS = GATEWAY_STEPS.slice(5);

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

function decodeHtmlEntities(html) {
  return html
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&middot;|&#183;|&#xb7;/gi, '·')
    .replace(/&hellip;|&#8230;/gi, '…')
    .replace(/&mdash;|&#8212;/gi, '—');
}

function stripTagsToText(html) {
  return decodeHtmlEntities(html.replace(/<svg[\s\S]*?<\/svg>/gi, '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function getAttr(attrString, name) {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i').exec(attrString);
  return match ? decodeHtmlEntities(match[1]) : null;
}

function splitClasses(classAttr) {
  return new Set((classAttr || '').split(/\s+/).filter(Boolean));
}

function parseWaitingTrackHtml(html) {
  const wrapperMatch = /<div\b([^>]*)>([\s\S]*)<\/div>\s*$/i.exec(html.trim());
  const wrapperAttrs = wrapperMatch ? wrapperMatch[1] : '';
  const olMatch = /<ol\b([^>]*)>([\s\S]*?)<\/ol>/i.exec(html);
  assert.ok(olMatch, 'Waiting StepTrack must render an <ol> step track');

  const olAttrs = olMatch[1];
  const olInner = olMatch[2];
  const olClasses = splitClasses(getAttr(olAttrs, 'class'));
  const styleAttr = getAttr(olAttrs, 'style') || '';
  const progressMatch = /--progress\s*:\s*([0-9]*\.?[0-9]+)/i.exec(styleAttr);
  const progress = progressMatch ? Number.parseFloat(progressMatch[1]) : null;

  const items = [];
  const liRegex = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
  let liMatch;
  while ((liMatch = liRegex.exec(olInner)) !== null) {
    const attrs = liMatch[1];
    items.push({
      classes: splitClasses(getAttr(attrs, 'class')),
      dataState: getAttr(attrs, 'data-state'),
      ariaCurrent: getAttr(attrs, 'aria-current'),
      text: stripTagsToText(liMatch[2]),
    });
  }

  const afterOlHtml = html.slice(olMatch.index + olMatch[0].length);
  const statusText = stripTagsToText(afterOlHtml);

  return {
    wrapperRole: getAttr(wrapperAttrs, 'role'),
    wrapperClasses: splitClasses(getAttr(wrapperAttrs, 'class')),
    olClasses,
    progress,
    items,
    statusText,
  };
}

function parseCssBlocks(css) {
  const clean = stripCssComments(css);
  const blocks = [];
  let i = 0;
  while (i < clean.length) {
    const openIdx = clean.indexOf('{', i);
    if (openIdx === -1) break;
    const prelude = clean
      .slice(i, openIdx)
      .replace(/@import[^;]*;/g, '')
      .trim();
    let depth = 1;
    let j = openIdx + 1;
    while (j < clean.length && depth > 0) {
      if (clean[j] === '{') depth += 1;
      else if (clean[j] === '}') depth -= 1;
      j += 1;
    }
    const body = clean.slice(openIdx + 1, j - 1);
    blocks.push({ prelude, body });
    i = j;
  }
  return blocks;
}

function collectStyleRules(css) {
  const rules = [];
  for (const block of parseCssBlocks(css)) {
    if (block.prelude.startsWith('@media')) {
      for (const inner of parseCssBlocks(block.body)) {
        if (!inner.prelude.startsWith('@')) {
          rules.push({
            media: block.prelude,
            selectors: inner.prelude.split(',').map((s) => s.trim()).filter(Boolean),
            body: inner.body,
          });
        }
      }
      continue;
    }
    if (block.prelude.startsWith('@')) continue;
    rules.push({
      media: null,
      selectors: block.prelude.split(',').map((s) => s.trim()).filter(Boolean),
      body: block.body,
    });
  }
  return rules;
}

describe('Sequential waiting step-progress (s5-ui-step-progress)', () => {
  describe('1. Pure waiting-stage logic in web/src/steps.js', () => {
    it('test_waiting_stages_define_five_ordered_gateway_steps_with_increasing_delays', () => {
      const { WAITING_STEP_STAGES, MAX_WAITING_STEP_INDEX } = stepsMod;

      assert.ok(
        Array.isArray(WAITING_STEP_STAGES),
        'web/src/steps.js must export WAITING_STEP_STAGES as an array',
      );
      assert.equal(
        WAITING_STEP_STAGES.length,
        5,
        'WAITING_STEP_STAGES must contain exactly 5 stages (indices 0..4, stopping at ask_ai)',
      );
      assert.equal(
        MAX_WAITING_STEP_INDEX,
        4,
        'web/src/steps.js must export MAX_WAITING_STEP_INDEX = 4',
      );
      assert.equal(
        GATEWAY_STEPS[MAX_WAITING_STEP_INDEX],
        'ask_ai',
        'MAX_WAITING_STEP_INDEX must point to the ask_ai gateway step',
      );

      assert.deepEqual(
        WAITING_STEP_STAGES.map((stage) => stage?.step),
        EXPECTED_WAITING_STEPS,
        'WAITING_STEP_STAGES must match gateway steps 0..4 in exact order',
      );

      for (const postAiStep of POST_AI_STEPS) {
        assert.equal(
          WAITING_STEP_STAGES.some((stage) => stage?.step === postAiStep),
          false,
          `WAITING_STEP_STAGES must never include post-AI step "${postAiStep}"`,
        );
      }

      assert.equal(
        WAITING_STEP_STAGES[0].delayMs,
        0,
        'First waiting stage (identity) must start immediately at delayMs === 0',
      );

      const seenMessages = new Set();
      for (let i = 0; i < WAITING_STEP_STAGES.length; i += 1) {
        const stage = WAITING_STEP_STAGES[i];
        assert.equal(
          typeof stage.delayMs,
          'number',
          `Stage ${i} (${stage.step}) must define numeric delayMs`,
        );
        assert.ok(
          Number.isFinite(stage.delayMs) && stage.delayMs >= 0,
          `Stage ${i} (${stage.step}) delayMs must be a finite non-negative number`,
        );
        if (i > 0) {
          assert.ok(
            stage.delayMs > WAITING_STEP_STAGES[i - 1].delayMs,
            `Stage ${i} delayMs (${stage.delayMs}) must strictly exceed previous stage (${WAITING_STEP_STAGES[i - 1].delayMs})`,
          );
        }

        assert.equal(
          typeof stage.message,
          'string',
          `Stage ${i} (${stage.step}) must define a plain-English string message`,
        );
        const trimmed = stage.message.trim();
        assert.ok(
          trimmed.length > 0,
          `Stage ${i} (${stage.step}) message must be non-empty`,
        );
        assert.equal(
          seenMessages.has(trimmed),
          false,
          `Stage ${i} (${stage.step}) message must be distinct from earlier stages`,
        );
        seenMessages.add(trimmed);
      }
    });

    it('test_clamp_waiting_step_index_clamps_into_0_to_4_and_handles_invalid_inputs', () => {
      const { clampWaitingStepIndex, MAX_WAITING_STEP_INDEX } = stepsMod;

      assert.equal(
        typeof clampWaitingStepIndex,
        'function',
        'web/src/steps.js must export clampWaitingStepIndex(index)',
      );
      assert.equal(MAX_WAITING_STEP_INDEX, 4);

      for (const valid of [0, 1, 2, 3, 4]) {
        assert.equal(
          clampWaitingStepIndex(valid),
          valid,
          `clampWaitingStepIndex(${valid}) must stay ${valid}`,
        );
      }

      for (const aboveMax of [5, 6, 7, 42, 999]) {
        assert.equal(
          clampWaitingStepIndex(aboveMax),
          4,
          `clampWaitingStepIndex(${aboveMax}) must clamp to 4 (ask_ai)`,
        );
      }

      for (const negative of [-1, -2, -50]) {
        assert.equal(
          clampWaitingStepIndex(negative),
          0,
          `clampWaitingStepIndex(${negative}) must clamp to 0`,
        );
      }

      for (const invalid of [undefined, null, Number.NaN, 'invalid', {}]) {
        assert.equal(
          clampWaitingStepIndex(invalid),
          0,
          `clampWaitingStepIndex(${String(invalid)}) must fall back to 0`,
        );
      }
    });

    it('test_get_waiting_step_state_progresses_sequentially_and_keeps_post_ai_steps_pending', () => {
      const { getWaitingStepState } = stepsMod;

      assert.equal(
        typeof getWaitingStepState,
        'function',
        'web/src/steps.js must export getWaitingStepState(stepIndex, activeIndex)',
      );

      for (let active = 0; active <= 4; active += 1) {
        const states = GATEWAY_STEPS.map((_step, idx) => getWaitingStepState(idx, active));
        const expected = GATEWAY_STEPS.map((_step, idx) => {
          if (idx < active) return 'done';
          if (idx === active) return 'active';
          return 'pending';
        });
        assert.deepEqual(
          states,
          expected,
          `Waiting states at activeIndex=${active} must mark <active done, ===active active, >active pending`,
        );
      }

      const maxStates = ['done', 'done', 'done', 'done', 'active', 'pending', 'pending'];
      for (const overIndex of [4, 5, 6, 99]) {
        const actual = GATEWAY_STEPS.map((_step, idx) => getWaitingStepState(idx, overIndex));
        assert.deepEqual(
          actual,
          maxStates,
          `activeIndex=${overIndex} must clamp at ask_ai (index 4) and keep response_check/presentation pending`,
        );
      }

      const initialStates = ['active', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending'];
      for (const underOrInvalid of [-1, -10, undefined, Number.NaN]) {
        const actual = GATEWAY_STEPS.map((_step, idx) => getWaitingStepState(idx, underOrInvalid));
        assert.deepEqual(
          actual,
          initialStates,
          `activeIndex=${String(underOrInvalid)} must clamp to 0`,
        );
      }

      // Explicit invariant: post-AI steps 5 (Checking the answer) and 6 (Showing you) NEVER leave pending
      for (const active of [-1, 0, 1, 2, 3, 4, 5, 6, 10, undefined]) {
        assert.equal(
          getWaitingStepState(5, active),
          'pending',
          `Step 5 (response_check) must always be pending while waiting (activeIndex=${String(active)})`,
        );
        assert.equal(
          getWaitingStepState(6, active),
          'pending',
          `Step 6 (presentation) must always be pending while waiting (activeIndex=${String(active)})`,
        );
      }
    });

    it('test_get_waiting_step_message_returns_clamped_plain_english_status_message', () => {
      const { WAITING_STEP_STAGES, getWaitingStepMessage } = stepsMod;

      assert.ok(Array.isArray(WAITING_STEP_STAGES) && WAITING_STEP_STAGES.length === 5);
      assert.equal(
        typeof getWaitingStepMessage,
        'function',
        'web/src/steps.js must export getWaitingStepMessage(activeIndex)',
      );

      for (let i = 0; i < WAITING_STEP_STAGES.length; i += 1) {
        assert.equal(
          getWaitingStepMessage(i),
          WAITING_STEP_STAGES[i].message,
          `getWaitingStepMessage(${i}) must return stage ${i}'s message`,
        );
      }

      for (const lowOrInvalid of [-1, undefined, null, Number.NaN]) {
        assert.equal(
          getWaitingStepMessage(lowOrInvalid),
          WAITING_STEP_STAGES[0].message,
          `getWaitingStepMessage(${String(lowOrInvalid)}) must clamp to stage 0 message`,
        );
      }

      for (const high of [5, 6, 99]) {
        assert.equal(
          getWaitingStepMessage(high),
          WAITING_STEP_STAGES[4].message,
          `getWaitingStepMessage(${high}) must clamp to stage 4 (ask_ai) message`,
        );
      }
    });
  });

  describe('2. StepTrack & SafetyJourneyWaiting component rendering and sequential timers', () => {
    it('test_step_track_waiting_defaults_to_stage_0_and_renders_all_seven_steps', async () => {
      const stepTrackMod = await loadSrcModule('components/StepTrack.jsx');
      const StepTrack = stepTrackMod.StepTrack || stepTrackMod.default;
      assert.equal(typeof StepTrack, 'function', 'StepTrack.jsx must export StepTrack');

      const html = renderToStaticMarkup(React.createElement(StepTrack, { waiting: true }));
      const track = parseWaitingTrackHtml(html);

      assert.equal(track.wrapperRole, 'status', 'Waiting container must expose role="status"');
      assert.ok(track.olClasses.has('journey'), 'Waiting <ol> must have class "journey"');
      assert.ok(track.olClasses.has('journey-running'), 'Waiting <ol> must have class "journey-running"');
      assert.notEqual(track.progress, null, 'Waiting <ol> must set inline --progress custom property');
      assert.ok(
        Math.abs(track.progress - 0) < 1e-3,
        `Default waiting --progress must start at 0, got ${track.progress}`,
      );

      assert.equal(track.items.length, 7, 'Waiting track must render all 7 gateway steps');
      for (let i = 0; i < GATEWAY_STEPS.length; i += 1) {
        const expectedLabel = stepFriendly(GATEWAY_STEPS[i]);
        assert.ok(
          track.items[i].text.includes(expectedLabel),
          `Step ${i} must display friendly label "${expectedLabel}", got "${track.items[i].text}"`,
        );
      }

      assert.equal(track.items[0].dataState, 'active', 'Step 0 must start with data-state="active"');
      assert.ok(
        track.items[0].classes.has('journey-waiting-active'),
        'Step 0 must have class "journey-waiting-active"',
      );
      assert.equal(track.items[0].ariaCurrent, 'step', 'Step 0 must have aria-current="step"');

      for (let i = 1; i < 7; i += 1) {
        assert.equal(
          track.items[i].dataState,
          'pending',
          `Step ${i} must start with data-state="pending"`,
        );
        assert.ok(
          track.items[i].classes.has('journey-waiting-pending'),
          `Step ${i} must start with class "journey-waiting-pending"`,
        );
        assert.equal(
          track.items[i].ariaCurrent,
          null,
          `Pending step ${i} must not carry aria-current`,
        );
      }

      assert.ok(
        track.statusText.includes('Step 1 of 7'),
        `Waiting status text must show "Step 1 of 7", got "${track.statusText}"`,
      );
      assert.ok(
        track.statusText.includes(stepFriendly('identity')),
        `Waiting status text must name "${stepFriendly('identity')}", got "${track.statusText}"`,
      );
      assert.equal(typeof stepsMod.getWaitingStepMessage, 'function');
      assert.ok(
        track.statusText.includes(stepsMod.getWaitingStepMessage(0)),
        `Waiting status text must include stage 0 message "${stepsMod.getWaitingStepMessage(0)}", got "${track.statusText}"`,
      );
    });

    it('test_step_track_waiting_advances_sequentially_across_stages_0_through_4', async () => {
      const stepTrackMod = await loadSrcModule('components/StepTrack.jsx');
      const StepTrack = stepTrackMod.StepTrack || stepTrackMod.default;

      for (let activeIndex = 0; activeIndex <= 4; activeIndex += 1) {
        const html = renderToStaticMarkup(
          React.createElement(StepTrack, { waiting: true, activeStepIndex: activeIndex }),
        );
        const track = parseWaitingTrackHtml(html);
        const expectedProgress = activeIndex / 6;

        assert.notEqual(
          track.progress,
          null,
          `Waiting <ol> must set --progress for activeStepIndex=${activeIndex}`,
        );
        assert.ok(
          Math.abs(track.progress - expectedProgress) < 1e-3,
          `Expected --progress=${expectedProgress.toFixed(4)} at activeStepIndex=${activeIndex}, got ${track.progress}`,
        );

        assert.equal(track.items.length, 7);
        let currentCount = 0;
        for (let i = 0; i < 7; i += 1) {
          const expectedState = i < activeIndex ? 'done' : i === activeIndex ? 'active' : 'pending';
          const item = track.items[i];

          assert.equal(
            item.dataState,
            expectedState,
            `At activeStepIndex=${activeIndex}, step ${i} must have data-state="${expectedState}"`,
          );
          assert.ok(
            item.classes.has(`journey-waiting-${expectedState}`),
            `At activeStepIndex=${activeIndex}, step ${i} must have class "journey-waiting-${expectedState}"`,
          );

          for (const otherState of ['done', 'active', 'pending']) {
            if (otherState !== expectedState) {
              assert.equal(
                item.classes.has(`journey-waiting-${otherState}`),
                false,
                `Step ${i} must not mix class "journey-waiting-${otherState}" with "${expectedState}"`,
              );
            }
          }

          if (i === activeIndex) {
            assert.equal(
              item.ariaCurrent,
              'step',
              `Active step ${i} must have aria-current="step"`,
            );
            currentCount += 1;
          } else {
            assert.equal(
              item.ariaCurrent,
              null,
              `Inactive step ${i} must not have aria-current`,
            );
          }
        }
        assert.equal(currentCount, 1, 'Exactly one waiting step must have aria-current="step"');

        const activeStepKey = GATEWAY_STEPS[activeIndex];
        assert.ok(
          track.statusText.includes(`Step ${activeIndex + 1} of 7`),
          `Status text at stage ${activeIndex} must show "Step ${activeIndex + 1} of 7", got "${track.statusText}"`,
        );
        assert.ok(
          track.statusText.includes(stepFriendly(activeStepKey)),
          `Status text at stage ${activeIndex} must include "${stepFriendly(activeStepKey)}", got "${track.statusText}"`,
        );
        assert.equal(typeof stepsMod.getWaitingStepMessage, 'function');
        assert.ok(
          track.statusText.includes(stepsMod.getWaitingStepMessage(activeIndex)),
          `Status text at stage ${activeIndex} must include stage message, got "${track.statusText}"`,
        );
      }
    });

    it('test_step_track_waiting_clamps_at_ask_ai_and_never_activates_post_ai_steps', async () => {
      const stepTrackMod = await loadSrcModule('components/StepTrack.jsx');
      const StepTrack = stepTrackMod.StepTrack || stepTrackMod.default;

      for (const highIndex of [4, 5, 6, 99]) {
        const html = renderToStaticMarkup(
          React.createElement(StepTrack, { waiting: true, activeStepIndex: highIndex }),
        );
        const track = parseWaitingTrackHtml(html);

        assert.notEqual(
          track.progress,
          null,
          `Waiting <ol> must set --progress when activeStepIndex=${highIndex}`,
        );
        assert.ok(
          Math.abs(track.progress - 4 / 6) < 1e-3,
          `--progress must cap at 4/6 for activeStepIndex=${highIndex}, got ${track.progress}`,
        );
        assert.ok(
          track.progress <= 4 / 6 + 1e-3,
          `--progress must never exceed 4/6 while waiting, got ${track.progress}`,
        );

        for (let i = 0; i <= 3; i += 1) {
          assert.equal(track.items[i].dataState, 'done');
          assert.ok(track.items[i].classes.has('journey-waiting-done'));
          assert.equal(track.items[i].ariaCurrent, null);
        }

        assert.equal(track.items[4].dataState, 'active', 'Step 4 (Asking the AI) must hold active');
        assert.ok(track.items[4].classes.has('journey-waiting-active'));
        assert.equal(track.items[4].ariaCurrent, 'step');

        for (const postIdx of [5, 6]) {
          assert.equal(
            track.items[postIdx].dataState,
            'pending',
            `Post-AI step ${postIdx} must stay pending even when activeStepIndex=${highIndex}`,
          );
          assert.ok(track.items[postIdx].classes.has('journey-waiting-pending'));
          assert.equal(track.items[postIdx].ariaCurrent, null);
        }

        assert.ok(track.statusText.includes('Step 5 of 7'));
        assert.ok(track.statusText.includes(stepFriendly('ask_ai')));
        assert.equal(typeof stepsMod.getWaitingStepMessage, 'function');
        assert.ok(track.statusText.includes(stepsMod.getWaitingStepMessage(4)));
        assert.equal(
          track.statusText.includes('Step 6 of 7') || track.statusText.includes('Step 7 of 7'),
          false,
          'Waiting status text must never claim Step 6 of 7 or Step 7 of 7',
        );
      }

      const negativeHtml = renderToStaticMarkup(
        React.createElement(StepTrack, { waiting: true, activeStepIndex: -2 }),
      );
      const negativeTrack = parseWaitingTrackHtml(negativeHtml);
      assert.notEqual(negativeTrack.progress, null);
      assert.ok(Math.abs(negativeTrack.progress - 0) < 1e-3);
      assert.equal(negativeTrack.items[0].dataState, 'active');
      assert.equal(negativeTrack.items[0].ariaCurrent, 'step');
      assert.equal(negativeTrack.items[1].dataState, 'pending');
      assert.ok(negativeTrack.statusText.includes('Step 1 of 7'));
    });

    it('test_safety_journey_waiting_forwards_optional_props_to_step_track', async () => {
      const secExplainMod = await loadSrcModule('SecurityExplain.jsx');
      const { SafetyJourneyWaiting } = secExplainMod;
      assert.equal(
        typeof SafetyJourneyWaiting,
        'function',
        'SecurityExplain.jsx must export SafetyJourneyWaiting',
      );

      // Default call (no props) starts at step 0
      const defaultTrack = parseWaitingTrackHtml(
        renderToStaticMarkup(React.createElement(SafetyJourneyWaiting)),
      );
      assert.notEqual(defaultTrack.progress, null, 'SafetyJourneyWaiting must set --progress');
      assert.ok(Math.abs(defaultTrack.progress - 0) < 1e-3);
      assert.equal(defaultTrack.items[0].dataState, 'active');
      assert.equal(defaultTrack.items[0].ariaCurrent, 'step');
      assert.ok(defaultTrack.statusText.includes('Step 1 of 7'));

      // Forwards activeStepIndex and className
      const stage3Track = parseWaitingTrackHtml(
        renderToStaticMarkup(
          React.createElement(SafetyJourneyWaiting, {
            activeStepIndex: 3,
            className: 'custom-waiting-panel',
          }),
        ),
      );
      assert.ok(
        stage3Track.wrapperClasses.has('journey-waiting') &&
          stage3Track.wrapperClasses.has('custom-waiting-panel'),
        'SafetyJourneyWaiting must forward className to StepTrack',
      );
      assert.ok(
        Math.abs(stage3Track.progress - 3 / 6) < 1e-3,
        `SafetyJourneyWaiting must forward activeStepIndex=3 (--progress=0.5), got ${stage3Track.progress}`,
      );
      assert.equal(stage3Track.items[2].dataState, 'done');
      assert.equal(stage3Track.items[3].dataState, 'active');
      assert.equal(stage3Track.items[3].ariaCurrent, 'step');
      assert.equal(stage3Track.items[4].dataState, 'pending');
      assert.ok(stage3Track.statusText.includes('Step 4 of 7'));
      assert.ok(stage3Track.statusText.includes(stepFriendly('sanitization')));
      assert.equal(typeof stepsMod.getWaitingStepMessage, 'function');
      assert.ok(stage3Track.statusText.includes(stepsMod.getWaitingStepMessage(3)));

      // Clamps out-of-bounds activeStepIndex through SafetyJourneyWaiting too
      const clampedTrack = parseWaitingTrackHtml(
        renderToStaticMarkup(React.createElement(SafetyJourneyWaiting, { activeStepIndex: 6 })),
      );
      assert.ok(Math.abs(clampedTrack.progress - 4 / 6) < 1e-3);
      assert.equal(clampedTrack.items[4].dataState, 'active');
      assert.equal(clampedTrack.items[5].dataState, 'pending');
      assert.equal(clampedTrack.items[6].dataState, 'pending');
    });

    it('test_step_track_schedules_sequential_waiting_timers_with_unmount_cleanup', () => {
      const source = stripJsComments(fs.readFileSync(STEP_TRACK_PATH, 'utf8'));

      assert.ok(
        /\buseState\s*\(/.test(source),
        'StepTrack.jsx must track timer-driven waiting progress with useState',
      );
      assert.ok(
        /\buseEffect\s*\(/.test(source),
        'StepTrack.jsx must schedule sequential stage advancement inside useEffect',
      );
      assert.ok(
        /\bWAITING_STEP_STAGES\b/.test(source) && /\bdelayMs\b/.test(source),
        'StepTrack.jsx must advance using WAITING_STEP_STAGES and each stage delayMs',
      );
      assert.ok(
        /\bsetTimeout\s*\(/.test(source),
        'StepTrack.jsx must schedule sequential stage transitions via setTimeout',
      );
      assert.ok(
        /\bclearTimeout\b/.test(source),
        'StepTrack.jsx must clean up pending waiting timers via clearTimeout on unmount/change',
      );
      assert.equal(
        /\bsetInterval\s*\(/.test(source),
        false,
        'StepTrack.jsx must not use an infinite setInterval loop for waiting steps',
      );
    });

    it('test_step_track_non_waiting_journey_and_timeline_modes_remain_intact', async () => {
      const stepTrackMod = await loadSrcModule('components/StepTrack.jsx');
      const StepTrack = stepTrackMod.StepTrack || stepTrackMod.default;

      const journeyHtml = renderToStaticMarkup(
        React.createElement(StepTrack, {
          variant: 'journey',
          answerData: {
            request_id: 'req-clean-01',
            status: 'ok',
            answer: 'Summary ready.',
            sources: [{ channel: 'dev', ts: '1700000000.000100' }],
            security: { masked: 0, suspicious: 0, blocked: 0, alarm: false },
          },
        }),
      );
      assert.ok(journeyHtml.includes('class="journey"'));
      assert.equal((journeyHtml.match(/data-state="done"/g) || []).length, 7);
      assert.ok(/--progress\s*:\s*1\b/.test(journeyHtml));

      const timelineHtml = renderToStaticMarkup(
        React.createElement(StepTrack, {
          variant: 'timeline',
          steps: [
            { step: 'identity', decision: 'passed' },
            { step: 'authorization', decision: 'stopped', reason_code: 'NOT_CHANNEL_MEMBER' },
          ],
        }),
      );
      assert.ok(timelineHtml.includes('class="timeline"'));
      assert.ok(timelineHtml.includes('data-state="passed"'));
      assert.ok(timelineHtml.includes('data-state="stopped"'));
      assert.ok(timelineHtml.includes('data-state="not_run"'));
    });
  });

  describe('3. CSS rules in web/src/index.css (no blind scan loop, visible progress bar, theme tokens)', () => {
    it('test_css_removes_blind_round_robin_scan_animation_from_waiting_track', () => {
      const css = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
      const rules = collectStyleRules(css);

      const scanOffenders = [];
      const runningIconInfiniteOffenders = [];

      for (const rule of rules) {
        if (/animation(?:-name)?\s*:[^;]*\bscan\b/i.test(rule.body)) {
          scanOffenders.push(rule.selectors.join(', '));
        }

        for (const selector of rule.selectors) {
          if (
            selector.includes('.journey-running') &&
            selector.includes('.journey-icon') &&
            !selector.includes('.journey-waiting-active')
          ) {
            if (/\bscan\b/i.test(rule.body) || /\binfinite\b/i.test(rule.body)) {
              runningIconInfiniteOffenders.push(selector);
            }
          }
        }
      }

      assert.deepEqual(
        scanOffenders,
        [],
        `Blind round-robin "scan" animation must be removed from index.css rules: ${scanOffenders.join('; ')}`,
      );
      assert.deepEqual(
        runningIconInfiniteOffenders,
        [],
        `.journey-running .journey-icon must not run an infinite loop animation: ${runningIconInfiniteOffenders.join('; ')}`,
      );
    });

    it('test_css_keeps_journey_running_progress_bar_visible', () => {
      const css = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
      const rules = collectStyleRules(css);

      const hiddenRunningAfter = [];
      for (const rule of rules) {
        for (const selector of rule.selectors) {
          if (/\.journey-running\s*::?after\b/.test(selector)) {
            if (/display\s*:\s*none\b/i.test(rule.body)) {
              hiddenRunningAfter.push(selector);
            }
          }
        }
      }

      assert.deepEqual(
        hiddenRunningAfter,
        [],
        '.journey-running::after must NOT set display: none so the --progress bar advances visibly',
      );

      const progressAfterRule = rules.find(
        (rule) =>
          rule.media === null &&
          rule.selectors.some((s) => /\.journey\s*::?after\b/.test(s)) &&
          /var\(\s*--progress\b/.test(rule.body),
      );
      assert.ok(
        progressAfterRule,
        '.journey::after must remain driven by var(--progress) for sequential bar fill',
      );
    });

    it('test_css_defines_waiting_step_state_classes_and_pulses_only_active_step', () => {
      const css = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
      const rules = collectStyleRules(css);

      const rulesFor = (className) =>
        rules.filter((rule) => rule.selectors.some((sel) => sel.includes(className)));

      const doneRules = rulesFor('.journey-waiting-done');
      const activeRules = rulesFor('.journey-waiting-active');
      const pendingRules = rulesFor('.journey-waiting-pending');

      assert.ok(doneRules.length > 0, 'web/src/index.css must define .journey-waiting-done styles');
      assert.ok(activeRules.length > 0, 'web/src/index.css must define .journey-waiting-active styles');
      assert.ok(
        pendingRules.length > 0,
        'web/src/index.css must define .journey-waiting-pending styles',
      );

      const activeHasPulse = activeRules.some((rule) =>
        /animation(?:-name)?\s*:[^;]*pulse/i.test(rule.body),
      );
      assert.ok(
        activeHasPulse,
        '.journey-waiting-active must apply a gentle pulse animation (e.g. pulse-ok) to the current step',
      );

      for (const [label, stateRules] of [
        ['.journey-waiting-done', doneRules],
        ['.journey-waiting-pending', pendingRules],
      ]) {
        const pulsingRules = stateRules.filter((rule) =>
          /animation(?:-name)?\s*:[^;]*(?:pulse|scan)/i.test(rule.body),
        );
        assert.equal(
          pulsingRules.length,
          0,
          `${label} must NOT pulse or scan — only .journey-waiting-active should pulse`,
        );
      }

      for (const [label, stateRules] of [
        ['.journey-waiting-done', doneRules],
        ['.journey-waiting-active', activeRules],
        ['.journey-waiting-pending', pendingRules],
      ]) {
        const usesThemeToken = stateRules.some((rule) => /var\(\s*--[a-z0-9-]+\s*\)/i.test(rule.body));
        assert.ok(
          usesThemeToken,
          `${label} must style colors using theme.css CSS custom properties (var(--...))`,
        );
      }
    });

    it('test_css_and_step_components_contain_zero_raw_color_literals_outside_theme_css', () => {
      const hexColorPattern =
        /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/g;
      const funcColorPattern = /\b(?:rgba?|hsla?)\s*\(/gi;

      const filesToCheck = [INDEX_CSS_PATH, STEP_TRACK_PATH, SECURITY_EXPLAIN_PATH, STEPS_JS_PATH];
      const violations = [];

      for (const filePath of filesToCheck) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const stripped = filePath.endsWith('.css') ? stripCssComments(raw) : stripJsComments(raw);
        const rel = path.relative(WEB_DIR, filePath);

        for (const match of stripped.matchAll(hexColorPattern)) {
          violations.push(`${rel}: raw hex color ${match[0]}`);
        }
        for (const match of stripped.matchAll(funcColorPattern)) {
          violations.push(`${rel}: raw color function ${match[0]}`);
        }
      }

      assert.deepEqual(
        violations,
        [],
        `Zero raw color literals allowed outside web/src/theme.css; found:\n${violations.join('\n')}`,
      );

      const themeCss = stripCssComments(fs.readFileSync(THEME_CSS_PATH, 'utf8'));
      assert.ok(
        themeCss.includes('--pulse-ok-start') && themeCss.includes('--pulse-ok-end'),
        'web/src/theme.css must keep --pulse-ok-start and --pulse-ok-end tokens for active step pulse',
      );
    });
  });

  describe('4. Invariants (no new dependencies, no /api/ask streaming, DOM-free steps.js)', () => {
    it('test_package_json_adds_no_new_dependencies', () => {
      const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));

      assert.deepEqual(
        Object.keys(pkg.dependencies || {}).sort(),
        ['react', 'react-dom'],
        'web/package.json dependencies must remain untouched (react, react-dom only)',
      );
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
        'web/package.json devDependencies must allow only authorized packages',
      );
    });

    it('test_no_streaming_added_to_ask_api_or_chat_flow', async () => {
      const streamingPattern =
        /\bEventSource\b|\bReadableStream\b|\bgetReader\b|text\/event-stream|\bWebSocket\b|\bstream\s*:\s*true\b/i;

      for (const filePath of [API_JS_PATH, CHAT_PAGE_PATH, STEP_TRACK_PATH, STEPS_JS_PATH]) {
        const stripped = stripJsComments(fs.readFileSync(filePath, 'utf8'));
        assert.equal(
          streamingPattern.test(stripped),
          false,
          `${path.relative(WEB_DIR, filePath)} must not introduce streaming for /api/ask`,
        );
      }

      const apiMod = await loadSrcModule('api.js');
      assert.equal(typeof apiMod.askQuestion, 'function', 'api.js must export askQuestion');

      const originalFetch = globalThis.fetch;
      const calls = [];
      try {
        globalThis.fetch = async (url, options) => {
          calls.push({ url, options });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              request_id: 'req-non-streaming-01',
              status: 'ok',
              answer: 'Single JSON response.',
              sources: [],
              security: { masked: 0, suspicious: 0, blocked: 0, alarm: false },
            }),
          };
        };

        const result = await apiMod.askQuestion('What happened in #dev?');
        assert.equal(calls.length, 1);
        assert.ok(calls[0].url.endsWith('/api/ask'));
        assert.equal(calls[0].options?.method, 'POST');
        assert.equal(calls[0].options?.credentials, 'include');
        assert.equal(calls[0].options?.headers?.['Content-Type'], 'application/json');
        assert.equal(calls[0].options?.headers?.Accept, undefined);
        assert.deepEqual(JSON.parse(calls[0].options?.body || '{}'), {
          question: 'What happened in #dev?',
        });
        assert.equal(result.status, 'ok');
        assert.equal(result.answer, 'Single JSON response.');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('test_steps_js_remains_pure_dom_free_and_preserves_steps_from_response', () => {
      const stripped = stripJsComments(fs.readFileSync(STEPS_JS_PATH, 'utf8'));

      assert.equal(
        /from\s+['"]react(?:-dom)?['"]|\.jsx['"]/.test(stripped),
        false,
        'web/src/steps.js must remain React-free and JSX-free',
      );
      assert.equal(
        /\b(?:document|window|localStorage|sessionStorage|HTMLElement)\b/.test(stripped),
        false,
        'web/src/steps.js must remain completely DOM-free',
      );

      const { stepsFromResponse } = stepsMod;
      assert.equal(typeof stepsFromResponse, 'function', 'steps.js must keep stepsFromResponse');

      const noAccess = stepsFromResponse({ status: 'no_access' });
      assert.equal(noAccess.length, 7);
      assert.equal(noAccess[0].state, 'done');
      assert.equal(noAccess[1].state, 'stopped');
      assert.equal(noAccess[6].state, 'skipped');

      const failClosed = stepsFromResponse(null, { status: 503, code: 'SECURITY_CHECK_UNAVAILABLE' });
      assert.equal(failClosed[3].state, 'stopped');
      assert.equal(failClosed[4].state, 'skipped');

      const timeout = stepsFromResponse(null, { status: 504, code: 'TIMEOUT' });
      assert.equal(timeout[4].state, 'stopped');
      assert.equal(timeout[5].state, 'skipped');
      assert.equal(timeout[6].state, 'skipped');
    });
  });
});
