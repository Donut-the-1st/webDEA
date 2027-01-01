/** The versions that the page shows (src/version.ts). */
import { describe, expect, test } from 'vitest';
import { BUILD, buildInfo } from '../src/version.ts';

describe("webDEA's version: the date of the build and the commit", () => {
  // late in the day in UTC: the date is another one east of Greenwich
  const now = new Date('2027-01-05T23:30:00Z');
  const noGit = (): string => {
    throw new Error('not a git repository');
  };

  test("GitHub's commit is used where it is set", () => {
    expect(buildInfo(now, '1a2b3c4d5e6f', noGit)).toEqual({ date: '2027-01-05', commit: '1a2b3c4' });
  });

  test.each([undefined, ''])('else the commit of the checkout (GITHUB_SHA %j)', (sha) => {
    expect(buildInfo(now, sha, () => 'fedcba9876543210\n')).toEqual({ date: '2027-01-05', commit: 'fedcba9' });
  });

  test('a build without git, such as of a downloaded zip, still has its date', () => {
    expect(buildInfo(now, undefined, noGit)).toEqual({ date: '2027-01-05', commit: 'unknown commit' });
  });

  test('without vite.config.ts, as in Node and in these tests, both are unknown', () => {
    expect(BUILD).toEqual({ date: 'unknown date', commit: 'unknown commit' });
  });
});
