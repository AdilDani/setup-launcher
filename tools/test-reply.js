'use strict';
/**
 * "Paste reply": pulling a setup out of an assistant's answer and saving it
 * into a draft, in a scratch setups folder.
 *
 *   node tools/test-reply.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.SETUP_LAUNCHER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-reply-'));
const setups = require('../src/setups');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n         ${err.message}`);
  }
}

const id = setups.createDraftFromPrompt('Work', 'VS Code left, Chrome right');
const fenced = [
  'Here is your setup:',
  '```json',
  JSON.stringify({ name: 'Something else', steps: [
    { type: 'launch', app: 'code', place: 'left-half' },
    { type: 'run', command: 'docker compose up -d', hidden: true },
  ] }, null, 2),
  '```',
  'The run step starts your containers.',
].join('\n');

test('a dry run reports the commands and writes nothing', () => {
  const res = setups.applyAssistantReply(id, fenced, { dryRun: true });
  assert.deepStrictEqual(res.commands, ['docker compose up -d']);
  assert.strictEqual(res.stepCount, 2);
  assert.strictEqual(setups.readSetup(id).steps.length, 0);
});

test('applying keeps the draft\'s own name and prompt', () => {
  setups.applyAssistantReply(id, fenced);
  const doc = setups.readSetup(id);
  assert.strictEqual(doc.name, 'Work');
  assert.strictEqual(doc.prompt, 'VS Code left, Chrome right');
  assert.strictEqual(doc.steps.length, 2);
});

test('unfenced JSON and a bare steps array are accepted', () => {
  assert.strictEqual(setups.extractJson('ok {"steps":[]} done').steps.length, 0);
  const res = setups.applyAssistantReply(id, 'Steps: [{"type":"delay","ms":500}]', { dryRun: true });
  assert.strictEqual(res.stepCount, 1);
});

test('a reply with no JSON or no steps is refused', () => {
  assert.throws(() => setups.applyAssistantReply(id, 'Sorry, I cannot help.'), /No JSON found/);
  assert.throws(() => setups.applyAssistantReply(id, '{"name":"x"}'), /no "steps"/);
  assert.throws(() => setups.applyAssistantReply(id, '```json\n{ broken\n```'), /does not parse/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
