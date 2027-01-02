// Which versions of webDEA and pyDEA the page was made from.
// No DOM: vite.config.ts and the tests use it in Node.

/** The pyDEA commit that the reference files (tests/reference) were made from. Change it when they are made again. */
export const PYDEA_COMMIT = 'f4657dd393c86cce78594a00ba241aa018d0e1d4';

export interface Build {
  date: string;
  commit: string;
}

/**
 * webDEA has no release numbers: its version is the date of the build (UTC)
 * and the commit, GitHub's or else the checkout's. `gitHead` throws without git.
 */
export function buildInfo(now: Date, sha: string | undefined, gitHead: () => string): Build {
  let commit = sha;
  if (!commit) {
    try {
      commit = gitHead();
    } catch {
      commit = '';
    }
  }
  return { date: now.toISOString().slice(0, 10), commit: commit.trim().slice(0, 7) || 'unknown commit' };
}

// vite.config.ts fills this in; Node and Vitest run without it
declare const __BUILD__: Build | undefined;
export const BUILD: Build = typeof __BUILD__ === 'undefined' ? { date: 'unknown date', commit: 'unknown commit' } : __BUILD__;
