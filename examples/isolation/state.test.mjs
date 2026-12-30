import { test, expect } from 'clot';

let count = 0;

test('increment', () => {
  count++;
});

test.isolate('clean start', () => {
  expect(count).toBe(0);
});

test.isolate.group('counter', () => {
  test('starts at zero', () => expect(count).toBe(0));
  test('increments', () => expect(++count).toBe(1));
});
