# webDEA

Data envelopment analysis (DEA) in the browser: a TypeScript port of [pyDEA](https://github.com/Donut-the-1st/pyDEA) that solves its linear programs with [HiGHS](https://highs.dev/) compiled to WebAssembly ([highs-js](https://github.com/ERGO-Code/highs-js)). Your data stays on your computer.

**Status: phase 1 (toolchain preview).** The page solves radial envelopment and multiplier models (CRS/VRS, input/output orientation) on built-in sample data. Scores match pyDEA. See [docs/decisions/0001-highs-js-and-toolchain.md](docs/decisions/0001-highs-js-and-toolchain.md) for the evidence and the plan.

## Development

Requires Node 22 or later.

```
npm ci
npm test          # core library tests in Node (Vitest)
npm run dev       # local page with hot reload
npm run build     # production build into dist/
```

Pushing to the default branch deploys to GitHub Pages through `.github/workflows/deploy.yml`. Set the repository's Pages source to "GitHub Actions".

## Licence

MIT, like pyDEA, whose models webDEA ports (see LICENSE). HiGHS and highs-js are MIT-licensed.
