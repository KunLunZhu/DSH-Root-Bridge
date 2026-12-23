#!/usr/bin/env node
'use strict';

// The prompt plugin must read its text at assembly time so prompt updates do
// not require restarting the DSH engine.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const repoRoot = path.resolve(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-prompt-plugin-'));
const promptFile = path.join(tmpRoot, 'prompt.txt');
fs.writeFileSync(promptFile, 'first prompt\n');
process.env.DSH_ROOT_BRIDGE_PROMPT_FILE = promptFile;

(async () => {
  try {
    const pluginUrl = pathToFileURL(path.join(repoRoot, 'share', 'root-bridge-prompt.js')).href + '?t=' + Date.now();
    const plugin = await import(pluginUrl);
    let section;
    plugin.apply({ systemPrompt: { section: (value) => { section = value; } } });
    assert.equal(section.name, 'dsh-root-bridge');
    assert.equal(section.order, 10250);
    assert.equal(typeof section.text, 'function');
    assert.equal(section.text(), 'first prompt');
    fs.writeFileSync(promptFile, 'second prompt\n');
    assert.equal(section.text(), 'second prompt', 'prompt text must be read again without reload');
    fs.rmSync(promptFile);
    assert.match(section.text(), /dsh-root/, 'missing prompt file must fall back safely');
    console.log('passed dynamic prompt plugin checks');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
