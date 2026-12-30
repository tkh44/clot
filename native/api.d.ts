export function test(name: string, fn: () => unknown): void;
export namespace test {
  function isolate(name: string, fn: () => unknown): void;
  namespace isolate {
    function group(name: string, define: () => void): void;
  }
  function skip(name: string, fn?: () => unknown): void;
}
export interface Matchers {
  readonly not: Matchers;
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toThrow(expected?: RegExp | ErrorConstructor): void;
}
export function expect(actual: unknown): Matchers;
