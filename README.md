# webDEA

webDEA is a browser version of [pyDEA](https://github.com/Donut-the-1st/pyDEA), a tool for data envelopment analysis (DEA). It has the same models and output as pyDEA, but there is nothing to install.

**[Open webDEA](https://donut-the-1st.github.io/webDEA/)** or read **[the guide](https://donut-the-1st.github.io/webDEA/help.html)**, which covers an example, your own data, the options and the results.

All of your data stays on your computer. Files are read, solved and saved inside the browser and are never uploaded anywhere. Once the page has loaded, you need an internet connection only to load an example or to open another page, such as the guide.

## Which pyDEA it follows

The [original pyDEA](https://github.com/araith/pyDEA) was written by Andrea Raith, Olga Perederieieva, Fariza Fauzi and others at the University of Auckland. webDEA follows [a fork of it](https://github.com/Donut-the-1st/pyDEA), which adds the slacks-based measure (SBM), non-increasing and non-decreasing returns to scale (NIRS and NDRS), and missing values (after [Kuosmanen 2009](https://doi.org/10.1057/jors.2008.132)). The foot of the page shows the exact version that webDEA matches, which is set in [src/version.ts](src/version.ts).

The [pyDEA user guide](https://araith.github.io/pyDEA/) explains the models in more detail. It is for the original, so it doesn't cover SBM, NIRS, NDRS or missing values. webDEA looks a bit different to pyDEA, but the options mean the same thing.

We use automated tests to compare the scores and output files from webDEA with those from pyDEA. Some models have more than one optimal solution, so webDEA may give different weights, peers or targets that are equally valid. This and the other intentional differences are explained in the [list of differences](docs/differences.md).

## Limitations

- **Browsers:** webDEA should work in current versions of Chrome, Edge, Firefox and Safari. It is tested using Chromium (which Chrome and Edge are based on), Firefox and WebKit (which Safari is based on), but not in Safari itself.
- **Large data:** in our tests 1,500 DMUs (the things being compared, such as hospitals) took between 5 and 20 seconds, depending on the model and browser. 5,000 DMUs also worked. 10,000 DMUs could be solved, but the solution was then too large to save, I will cook up a fix for this if someone needs it.

The guide has [the other limits](https://donut-the-1st.github.io/webDEA/help.html#saving-limits), such as data with very different sizes.

## Questions and problems

If something is not working, please [open an issue](https://github.com/Donut-the-1st/webDEA/issues) and include the options you used, what you expected and what happened instead. Issues are public, so please do not attach any confidential data. A small made-up example that shows the same problem is ideal.

## Citing

webDEA is based on pyDEA, so if you use it for research please cite the book chapter requested by the authors of pyDEA:

> Raith, A., Rouse, P. and Seiford, L.M. (2019). Benchmarking Using Data Envelopment Analysis: Application to Stores of a Post and Banking Business. In Huber, S., Geiger, M.J. and de Almeida, A.T. (eds), *Multiple Criteria Decision Making and Aiding: Cases on Models and Methods with Computer Implementations*, pp. 1–39. Springer, Cham. https://doi.org/10.1007/978-3-319-99304-1_1

They also ask you to refer to the pyDEA project:

> Raith, A., Perederieieva, O., Fauzi, F., Harton, K., Lee, A., Lin, K.M., Priddey, H. and Rouse, M. pyDEA. https://github.com/araith/pyDEA

## For developers

webDEA was vibed coded in TypeScript. The linear programs are solved using [HiGHS](https://highs.dev/), which [highs-js](https://github.com/ERGO-Code/highs-js) compiles to WebAssembly so that it can run in a browser. To work on webDEA you will need Node 22 or later.

```
npm ci          # install dependencies
npm run dev     # local page with hot reload
npm test        # tests in Node
npm run e2e     # tests in browsers
npm run build   # production build in dist/
```

[CLAUDE.md](CLAUDE.md) covers the architecture, browser tests and working rules, and [docs/parity.md](docs/parity.md) lists each pyDEA function and its status. Any changes to `main` are automatically deployed to GitHub Pages.

## Licence

webDEA uses the MIT licence, the same as pyDEA (see [LICENSE](LICENSE)). The licences of the bundled libraries are in [licenses/](licenses/). The site shows all of them, with a note on privacy, on its page of [copyright, licences and privacy](https://donut-the-1st.github.io/webDEA/legal.html).
