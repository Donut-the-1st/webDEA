# webDEA

webDEA is a browser version of [pyDEA](https://github.com/araith/pyDEA), a tool for data envelopment analysis (DEA). It has the same models and output as pyDEA, but there is nothing to install.

**[Open webDEA](https://donut-the-1st.github.io/webDEA/)** or read **[the guide](https://donut-the-1st.github.io/webDEA/help.html)**

All of your data stays on your computer. Files are read, solved and saved inside the browser and are never uploaded anywhere.

Once the page has loaded webDEA will work without an internet connection.

## Definitions

- **DMU:** a decision-making unit, which is one of the things being compared, for example a hospital or a bank branch.
- **Category:** a column of the data, which can be used as an input (what a DMU uses) or an output (what it produces).
- **Efficiency score:** how well a DMU turns its inputs into outputs compared with the other DMUs. In the standard models this is between 0 and 1, where 1 is efficient.

## Trying it out

If you do not have any data handy, there are some examples built in.

1. Open webDEA and choose **Hospitals (14 DMUs)** under **Example data**, then press **Load example**. This also chooses the inputs and outputs for you.
2. Press **Run**. The **Solution** tab will open and show the efficiency scores. (If you are typing in the data table when the run ends, the table stays open.) If you have run more than one model, their scores are side by side, and the other tabs have a **Model** choice above the table.
3. Have a look through the other tabs, then press **Save solution** if you want to keep the results.

If you change the data or the settings after a run, a notice above the results says that they are out of date. It goes when you run again or undo the change. Changes to a column that the run did not use do not count. The results on screen can still be saved, and the file has the settings of their own run. If the run used any advanced options, such as super efficiency or weight restrictions, a line above the results lists them.

Your browser asks before you close or reload the page if you have edited data or results that aren't saved, or if you have changed settings, choices of columns or weight restrictions since you last saved them with **Save parameters**. Loading a file or an example is not a change in itself. If choices or restrictions that you hadn't saved are still there afterwards, it keeps asking.

## Using your own data

1. **Set up a file.** This can be an Excel workbook (`.xlsx`, not the older `.xls`) or a `.csv` file, with one row for each DMU and one column for each category:

   | DMU | Staff | Beds | Patients |
   | --- | --- | --- | --- |
   | Hospital A | 20 | 151 | 100 |
   | Hospital B | 19 | 131 | 150 |
   | Hospital C | 25 | 160 | 160 |

   The category names go in the first row and the DMU names go in the first column. If the first row has only one cell, such as a title, and a later row has at least three, webDEA asks whether to use the headings below it. **Yes** leaves out the rows above them (data you save then does not include them), **No** takes the first row as the headings, and **Cancel** loads nothing. A title that fills two or more cells isn't recognised. In a file separated by semicolons, a title with a comma needs a semicolon after it (`Banks, 2025;;`, as Excel writes it), or the file is read as separated by commas. The same can happen if a heading has a comma (`Staff, FTE`): leave commas out of the headings in such files. A column right of the DMU names that has values but no heading is loaded, and webDEA names it ("Column C has values but no heading"): type a heading above it to use it. Its values are saved with the data, but one that is left alone in its row and column after editing is taken for a note when the saved file is loaded again: it is not shown, and saving again leaves it out. A row whose only values are in such columns, such as a note of two cells beside the table, is left out of a run. A single note to the right of the table, alone in its row and in a column with nothing else, is ignored. A note below the table or to the left of it must be the only thing in its row, and is then reported as a DMU left out of the run. Every DMU needs a name of its own, and the same goes for categories. A category name also can't contain a semicolon, and a heading you type can't be a number. A number that is already a heading in the file is fine, if no other column has the same one.

2. **Load the file** using **Load data...**, or type the data straight into the table. You can also paste cells copied from Excel (see below). If the workbook has more than one sheet, webDEA will ask which one to use. If you load another file later, such as a corrected one, the columns with the same headings keep their choices and weight restrictions. A message says which were kept and which are not in the new file.
3. **Choose the inputs and outputs** using the **Use column as** list above each column.
4. **Choose the options** on the **Parameters** tab. By default this is an input-oriented envelopment model with variable returns to scale (VRS). The less common options are under **Advanced options**, which starts closed. Its heading always lists the ones that are on, including weight restrictions.
5. **Press Run.** If it is taking too long, **Cancel** will stop it.
6. **Save the solution** as either an Excel workbook or a zip file of csv files.

Press Enter to move down a row while typing. In the last row it adds a new one.

**To paste from Excel**, click the cell where the cells should start, then press Ctrl+V (⌘V on a Mac). The table grows to fit, and cells outside the pasted block don't change. A whole table, pasted on the heading of the DMU names (the top left cell), replaces the data as loading a file does: columns with the same headings keep their choices, and webDEA asks about a title above the headings. **Undo** above the table brings back everything as it was, until you change or save something. Excel copies numbers as it shows them, so 0.3333 shown as 0.33 is pasted as 0.33. Load the file instead to keep every digit. If a comma could be a decimal mark or a thousands mark, webDEA asks which it is.

**To copy to Excel**, press **Copy table** on the **Data** or **Solution** tab, then paste into Excel. It copies every row, also those on other pages, with the headings. On the **Solution** tab it copies the table you are looking at, with the exact numbers instead of the six decimals shown (Excel keeps 15 digits of what you paste). Text that looks like a formula, such as a DMU named `=1+1`, gets a `'` in front so that Excel doesn't run it. The `'` shows in the cell, so the name becomes `'=1+1`. webDEA takes it away if you paste the table back. Excel turns a name such as `001` into 1 and `1-2` into a date, and an Excel set to decimal commas can read `1.234` as 1234. Use **Save solution** or **Save data** with an xlsx file when this matters.

**To print** the data or the table of results you are looking at, use your browser's **Print** (Ctrl+P, or ⌘P on a Mac). It prints every row, also those on other pages. A table with many columns is printed in parts below each other, each with the DMU names.

Every value in a category you use must be a number that is zero or more. The table highlights any zeros, along with any cells that are negative or not a number. Zeros are allowed, but a column with any of the other problems can't be chosen until those cells are fixed. A column you have already chosen stays chosen if a cell or its heading goes bad: it is marked, and **Run** tells you what is wrong instead of solving. Correct it, or set the column to **Not used**. Values like these in columns you don't use never stop a run.

Empty cells are treated as missing values. By default a DMU with a missing value in a category you use is left out of the run, and webDEA will tell you which ones were left out. The **Missing values** option can keep them in instead.

An empty cell means "not recorded". With dummy values, a DMU with a gap is scored without the missing value, so its score is not fully comparable with the others:

- A missing output counts as 0. A missing input is left out while that DMU is scored, and weight restrictions on a missing value do not apply to it.
- A DMU that lacks an input, and whose other discretionary inputs are all 0, is left out of the run, because nothing is left to reduce. The same goes for a DMU that lacks an output, and whose other discretionary outputs are all 0. webDEA tells you which ones. They are left out in both orientations, also where they could get a score, so that every model of a run has the same DMUs. A DMU whose inputs or outputs are all recorded as 0 stays in the run.
- A DMU that lacks an input is not a peer of a DMU that has it. This can raise the score of a DMU with complete data.
- Neither an empty cell nor a 0 is a full answer for an input that a DMU really does not have. With an empty cell, the DMU gets no credit for doing without the input. With a 0, only DMUs that also have a 0 can be its peers, so it can be efficient whatever its other values are.
- Kuosmanen (2009) uses a large number for a missing input instead, so scores can differ from the article. In its Example 2, DMU E, which lacks the same input as DMU A, gets 0.25 here and 0.44 in Table 2. DMU D, which has no gap, gets 0.67 here and 0.64 in Table 2, where A is one of its peers.

## Options

| Option | Choices |
| --- | --- |
| Returns to scale | Constant (CRS), variable (VRS), non-increasing (NIRS) and non-decreasing (NDRS). More than one can be run at once. |
| Orientation | Input, output or both, and non-oriented for SBM (shown once SBM is chosen) |
| Form | Envelopment or multiplier form |
| Measure | Radial, or slacks-based (SBM) |
| Inputs and outputs | Non-discretionary and weakly disposable categories |
| Categorical variable | Only compares a DMU with others at the same level or a lower (less favourable) one |
| Weight restrictions | Absolute, virtual and price ratio, in the **Weights editor** tab, for example `Staff <= 0.02` or `Staff/Beds <= 5`. **Run** stops on a restriction it can't use. |
| Missing values | Leave out any DMU with a missing value, or keep it by using dummy values, which scores the DMU without the missing value (after [Kuosmanen 2009](https://doi.org/10.1057/jors.2008.132)). Dummy values can't be used for weakly disposable categories or the categorical variable. |
| Two phase | Maximises the slacks in a second step (envelopment form only). Can't be used with absolute or virtual weight restrictions. With price ratios it can be Unbounded; the Targets sheet then explains it. |
| Super efficiency | Leaves each DMU out of its own comparison, so that the efficient DMUs can be ranked (scores can be above 1) |
| Peel the onion | Sorts the DMUs into tiers, by removing the efficient ones and solving again with what is left |

Not everything can be combined. SBM does not work with the multiplier form, two phase, super efficiency or weight restrictions. An option that can't be chosen says why below it.

Scores do not depend on the units of the data. The exception is an input or output with one very large value: a value of 1e-9 or less in your units may then not count (see [Limitations](#limitations-and-other-notes)), so scores can depend on the units. The bounds of absolute weight restrictions and price ratios, and the multiplier tolerance, are in the units of the data, so convert them if you change the units. Two phase maximises the sum of the slacks in those units, so its peers and targets can depend on them. Slacks in columns more than about a million times smaller than the largest one count more, because the solver could miss them otherwise.

The bound of a price ratio A/B can't be far too large or far too small for the values of A and B. If the bound times the largest value of A, divided by the largest value of B, is more than about 5e14 or less than about 2e-15 (a bound of 0 is allowed), the run stops with a message. Then check that the bound is in the units of the data, and correct it or remove the restriction. If DMU sizes differ greatly (the largest value of an input or output is more than 10,000 times its smallest one), this holds for the values of each DMU. A DMU with a missing value can then stop the run through a restriction that isn't used for it. Already from about 1e9 or 1e-9 for that number, the second phase of two phase can have no solution for a DMU, which then shows a status instead of second-phase results.

The [pyDEA user guide](https://araith.github.io/pyDEA/) explains the models in more detail. webDEA looks a bit different to pyDEA, but the options mean the same thing.

## Results

The solution is split into the following sheets. On the page each one has its own tab. The first tab shows the scores of all models side by side, and the others show one model at a time. The saved file has every model on each sheet, one below the other.

| Sheet | Tab on the page | What it shows |
| --- | --- | --- |
| EfficiencyScores | Efficiency | The efficiency score of each DMU. If dummy values were used for missing values, a last column says which values a DMU lacks. |
| Peers | Peers | The efficient DMUs each DMU is compared with, and their weights (lambdas). If CRS and VRS are both run with the radial measure, this also shows the returns to scale of each DMU. |
| PeerCount | Peer count | How often each efficient DMU is a peer |
| InputOutputWeights | Weights | The weight of each input and output |
| WeightedData | Weighted data | Each weight multiplied by the DMU's data (not included for SBM) |
| Targets | Targets | The input and output values that would make each DMU efficient |
| OnionRank | Onion rank | The tier of each DMU (only included for peel the onion) |
| Parameters | Parameters | The options used for the run, along with any DMUs that were left out and any dummy values that were used |

If you save as csv there are two styles to pick from. **Safe for spreadsheets** is the default, and is the one to use if the files will be opened in a spreadsheet. **pyDEA format** writes the files in the same way as pyDEA.

## Saving your settings

**Save parameters** downloads your chosen options as a text file, which can be read by both webDEA and pyDEA. To load it again, press **Load parameters…** and select both the parameters file and the data file. Both are needed because a browser is not allowed to go and find the data file by itself. If you only want the model options, tick **Load without data** first and the data already in the table will be kept.

webDEA does not remember anything between visits, so save your data, parameters and solution before closing the page.

## Limitations and other notes

- **Browsers:** webDEA should work in current versions of Chrome, Edge, Firefox and Safari. It is tested using Chromium (which Chrome and Edge are based on), Firefox and WebKit (which Safari is based on), but not in Safari itself.
- **Large data:** in our tests 1,500 DMUs took between 5 and 20 seconds, depending on the model and browser. 5,000 DMUs also worked. 10,000 DMUs could be solved, but the solution was then too large to save, I will cook up a fix for this if someone needs it.
- **DMUs of very different sizes:** if the largest value of an input or output is more than 10,000 times its smallest one, webDEA scales the data for each DMU separately, so the run takes longer. If sizes differ by 10 million times or more, a score in the multiplier form can very rarely be wrong (less rarely if a very large DMU has missing values), so check such data with the envelopment form. From about 10 billion times, both forms can be wrong. Some values don't count here: zeros, missing values, values of about 1e-14 times the largest one or less, and a value of 1e-9 or less that is also at least about a billion times smaller than the DMU's other values suggest.
- **Matching pyDEA:** we use automated tests to compare the scores and output files from webDEA with those from pyDEA. Some models have more than one optimal solution, so webDEA may give different weights, peers or targets that are equally valid. This and the other intentional differences are explained in the [list of differences](docs/differences.md).
- **European csv files:** files that use semicolons between values can also be read, with decimal commas (`1,5`) or points (`1.5`). webDEA works out the decimal mark from the values, and the other of the two marks separates thousands (`1.234,5`). If the values don't show it, such as when `1.234` is the only kind of value, or the file uses both, it asks you. A number with thousands marks never starts with 0, so `0.123` can only have a decimal point. A value that doesn't fit your answer is marked as not a number: one such as `12.34` in a file with decimal commas gets a question mark (`12.34?`), also in data you save, so correct it in the table or the file.

## Questions and problems

If something is not working, please [open an issue](https://github.com/Donut-the-1st/webDEA/issues) and include the options you used, what you expected and what happened instead. Issues are public, so please do not attach any confidential data. A small made-up example that shows the same problem is ideal.

## Citing

webDEA is based on pyDEA, so if you use it for research please cite the book chapter requested by the authors of pyDEA:

> Raith, A., Rouse, P. and Seiford, L.M. (2019). Benchmarking Using Data Envelopment Analysis: Application to Stores of a Post and Banking Business. In Huber, S., Geiger, M.J. and de Almeida, A.T. (eds), *Multiple Criteria Decision Making and Aiding: Cases on Models and Methods with Computer Implementations*, pp. 1–39.

## For developers

webDEA was vibed coded in TypeScript. The linear programs are solved using [HiGHS](https://highs.dev/), which [highs-js](https://github.com/ERGO-Code/highs-js) compiles to WebAssembly so that it can run in a browser. To work on webDEA you will need Node 22 or later.

```
npm ci          # install dependencies
npm run dev     # local page with hot reload
npm test        # tests in Node
npm run build   # production build in dist/
```

[CLAUDE.md](CLAUDE.md) covers the architecture, browser tests and working rules, and [docs/parity.md](docs/parity.md) lists each pyDEA function and its status. Any changes to `main` are automatically deployed to GitHub Pages.

## Licence

webDEA uses the MIT licence, the same as pyDEA (see [LICENSE](LICENSE)). The licences of the bundled libraries are in [licenses/](licenses/). The site shows all of them, with a note on privacy, on its page of copyright, licences and privacy, which is linked at the foot of the page.
