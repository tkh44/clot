'use strict';

let entries;
let group;
function validate(name) {
  if (!entries) throw Error('Register tests while loading a file with clot');
  if (typeof name !== 'string' || !name.trim()) throw TypeError('Expected a nonempty test name');
}
function callback(fn, count) {
  if (count !== 2 || typeof fn !== 'function' || fn.length !== 0)
    throw TypeError('Expected test(name, () => ...), including async functions');
}
function add(name, fn) {
  validate(name);
  if (group) group.isolated.push({ name: group.name + ' > ' + name, fn });
  else entries.push({ name, fn });
}

exports.test = function test(name, fn) {
  callback(fn, arguments.length);
  add(name, fn);
};
exports.test.skip = function skip(name) {
  add(name, null);
};
exports.test.isolate = function isolate(name, fn) {
  validate(name);
  callback(fn, arguments.length);
  if (group) throw Error('Cannot nest isolated tests or groups');
  entries.push({ name, isolated: [{ name, fn }] });
};
exports.test.isolate.group = function isolatedGroup(name, define) {
  validate(name);
  callback(define, arguments.length);
  if (group) throw Error('Cannot nest isolated tests or groups');
  group = { name, isolated: [] };
  try {
    const value = define();
    if (typeof value?.then === 'function') {
      Promise.resolve(value).catch(() => {});
      throw TypeError('Register isolated groups synchronously');
    }
    if (!group.isolated.length) throw Error('Empty isolated group: ' + name);
    entries.push(group);
  } finally {
    group = undefined;
  }
};

// Keep the registration window closed while cases execute.
exports.collect = async function collect(load) {
  const cases = [];
  entries = cases;
  try {
    await load();
  } finally {
    entries = undefined;
  }
  if (!cases.length)
    throw Error(
      "No tests registered. Import { test } from 'clot' or run 'clot node' for node:test suites."
    );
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
