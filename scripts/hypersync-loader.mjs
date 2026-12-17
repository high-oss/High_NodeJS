// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * Turns the vendored browser bundle `vendor/hypersync/hslibo.js` into an
 * importable module, at build and test time, without editing the file.
 *
 * `hslibo.js` is a script that declares `var HSLib = ...` and reads browser
 * globals. Its source is placed inside a function whose parameters stand in
 * for those globals, so that
 *
 * - every call returns a fresh, independent copy of the library (its client is
 *   a singleton per copy),
 * - its WebSocket, console, timers and clock are the ones the SDK passes in,
 * - it cannot reach a document, storage or `fetch`, and
 * - the result is inlined into `dist/`, so nothing is read from disk at run time.
 *
 * Imported as `hypersync:hslibo` (typed in `src/feed/hslibo.d.ts`).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SPECIFIER = 'hypersync:hslibo';
const VENDOR_PATH = fileURLToPath(new URL('../vendor/hypersync/hslibo.js', import.meta.url));

/** The names the bundle resolves against the wrapper instead of the real globals. */
const INJECTED = 'WebSocket, console, Date, setTimeout, clearTimeout, setInterval, clearInterval';
const BLOCKED = 'window, document, localStorage, sessionStorage, indexedDB, fetch';

function moduleSource() {
  return [
    'export default function createHsLib(env) {',
    `  const { ${INJECTED} } = env;`,
    `  const [${BLOCKED}] = [];`,
    readFileSync(VENDOR_PATH, 'utf8'),
    '  return HSLib;',
    '}',
    '',
  ].join('\n');
}

export const esbuildHsLib = {
  name: 'hypersync-hslibo',
  setup(build) {
    build.onResolve({ filter: /^hypersync:hslibo$/ }, () => ({ path: SPECIFIER, namespace: 'hypersync' }));
    build.onLoad({ filter: /.*/, namespace: 'hypersync' }, () => ({ contents: moduleSource(), loader: 'js' }));
  },
};

export const viteHsLib = {
  name: 'hypersync-hslibo',
  enforce: 'pre',
  resolveId: (id) => (id === SPECIFIER ? `\0${SPECIFIER}` : null),
  load: (id) => (id === `\0${SPECIFIER}` ? moduleSource() : null),
};
