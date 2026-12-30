'use strict';

let register;
exports.test = function test(name, fn) {
  if (!register) throw Error('Register tests while loading a file with clot fast');
  if (arguments.length !== 2 || typeof fn !== 'function' || fn.length !== 0)
    throw TypeError('Expected test(name, () => ...), including async functions');
  register(name, fn);
};
exports.test.skip = function skip(name) {
  if (!register) throw Error('Register tests while loading a file with clot fast');
  register(name, null);
};

// Keep the registration window closed while cases execute.
exports.collect = async function collect(load) {
  const cases = [];
  register = (name, fn) => {
    if (typeof name !== 'string' || !name.trim()) throw TypeError('Expected a nonempty test name');
    cases.push({ name, fn });
  };
  try {
    await load();
  } finally {
    register = undefined;
  }
  if (!cases.length)
    throw Error("No tests registered. Import { test } from 'clot' or use the node:test command.");
  return cases;
};

exports.expect = function expect(actual) {
  return match(actual, false);
};

function match(actual, invert) {
  return {
    get not() {
      return match(actual, !invert);
    },
    toBe(expected) {
      if (Object.is(actual, expected) === invert) {
        const assert = require('node:assert/strict');
        (invert ? assert.notStrictEqual : assert.strictEqual)(actual, expected);
      }
    },
    toEqual(expected) {
      const assert = require('node:assert/strict');
      (invert ? assert.notDeepStrictEqual : assert.deepStrictEqual)(actual, expected);
    },
    toThrow(expected) {
      const assert = require('node:assert/strict');
      (invert ? assert.doesNotThrow : assert.throws)(actual, expected);
    },
  };
}
