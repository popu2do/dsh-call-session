import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveRootContext } from '../lib/workspace.mjs';

const CORDIS_ROOT = Symbol.for('cordis.root');

/**
 * Cordis 4.2 dropped the `ctx.root` string property and moved the root to
 * `ctx[Symbol.for('cordis.root')]`; reading the old name inside a plugin fiber
 * throws instead of returning undefined. These cases pin the resolution order
 * that every root read in the plugin now shares.
 */

test('Cordis 4.2 shape: reads the root symbol without touching the string property', () => {
  const root = { agents: {} };
  const ctx = new Proxy({}, {
    get(_target, property) {
      if (property === CORDIS_ROOT) return root;
      if (property === 'root') throw new Error('cannot get property "root" without inject');
      return undefined;
    }
  });

  assert.equal(resolveRootContext(ctx), root);
});

test('the root symbol wins over the legacy string property', () => {
  const ctx = { [CORDIS_ROOT]: { id: 'symbol' }, root: { id: 'legacy' } };

  assert.deepEqual(resolveRootContext(ctx), { id: 'symbol' });
});

test('Cordis 4.1 shape: falls back to the legacy string property', () => {
  const root = { id: 'legacy' };

  assert.equal(resolveRootContext({ root }), root);
});

test('neither shape resolves to null without throwing', () => {
  assert.equal(resolveRootContext({}), null);
  assert.equal(resolveRootContext(null), null);
});
