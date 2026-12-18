import { describe, expect, it } from 'vitest';
import { matchesAuthoredCapsulePath } from '../scripts/lib/capsule-width-witness.js';

const outer = 'M12 1.5C15 1.5 17 3 17 6L17 12C17 15 15 16.8 12 16.8C9 16.8 7 15 7 12L7 6C7 3 9 1.5 12 1.5Z';
const counter = 'M12 3.3C10 3.3 8.8 4.5 8.8 6L8.8 12C8.8 14 10 15 12 15C14 15 15.2 14 15.2 12L15.2 6C15.2 4.5 14 3.3 12 3.3Z';
const narrowOuter = 'M12 1.5C14.7 1.5 16.5 3 16.5 6L16.5 12C16.5 15 14.7 16.8 12 16.8C9.3 16.8 7.5 15 7.5 12L7.5 6C7.5 3 9.3 1.5 12 1.5Z';
const narrowCounter = 'M12 3.3C10.3125 3.3 9.3 4.5 9.3 6L9.3 12C9.3 14 10.3125 15 12 15C13.6875 15 14.7 14 14.7 12L14.7 6C14.7 4.5 13.6875 3.3 12 3.3Z';

describe('raw authored contour correspondence rejects equal-bbox impostors', () => {
  it('admits exact cubic/control law and equivalent H/V or relative spelling', () => {
    expect(matchesAuthoredCapsulePath(outer + counter, narrowOuter + narrowCounter, .9)).toBe(true);
    expect(matchesAuthoredCapsulePath(outer.replace('L17 12', 'V12').replace('L7 6', 'V6'), narrowOuter, .9)).toBe(true);
    expect(matchesAuthoredCapsulePath('m12 1.5c3 0 5 1.5 5 4.5v6c0 3 -2 4.8 -5 4.8c-3 0 -5 -1.8 -5 -4.8v-6c0 -3 2 -4.5 5 -4.5z', narrowOuter, .9)).toBe(true);
  });

  it.each([
    ['jagged L segments replace C', narrowCounter.replace(/C([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)/g, 'L$1 $2L$3 $4L$5 $6')],
    ['self-crossing counter keeps identical bbox', 'M9.3 3.3L14.7 15L9.3 15L14.7 3.3Z'],
    ['wrong x control preserves bbox', narrowCounter.replace('C10.3125 3.3', 'C10.5 3.3')],
    ['wrong y control preserves bbox', narrowCounter.replace('C10.3125 3.3', 'C10.3125 3.4')],
    ['counter contour reversed', 'M12 3.3C13.6875 3.3 14.7 4.5 14.7 6L14.7 12C14.7 14 13.6875 15 12 15C10.3125 15 9.3 14 9.3 12L9.3 6C9.3 4.5 10.3125 3.3 12 3.3Z'],
    ['closure replaced by endpoint', narrowCounter.replace(/Z$/, 'L12 3.3')],
  ])('refuses %s with otherwise unchanged measured bbox', (_, imposter) => {
    expect(matchesAuthoredCapsulePath(outer + counter, narrowOuter + imposter, .9)).toBe(false);
  });

  it.each(['garbageM0 0L1 1Z', 'M0 0A1 1 0 0 0 1 1Z', 'M0 0C0 1 2Z', 'M0 0L1 1', 'M0 0L1 1ZZ'])('refuses malformed/unsupported path %s', d => {
    expect(matchesAuthoredCapsulePath(outer, d, .9)).toBe(false);
  });
});
