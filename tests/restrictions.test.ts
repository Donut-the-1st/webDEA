/**
 * The check of weight restrictions that the page's button and Run share
 * (src/core/restrictions.ts), with the cases of pyDEA's
 * tests/test_restriction_check.py.
 */
import { describe, expect, test } from 'vitest';
import { makeParameters, parameterItems } from '../src/core/params.ts';
import { boundsOf, furtherRatioBounds, checkRestriction, chosenCategories, describeRestrictionProblems, describeUnusableRestrictions, readRestriction, renameCategories, restrictionCategories, restrictionProblem } from '../src/core/restrictions.ts';
import type { Restriction, RestrictionKind } from '../src/core/restrictions.ts';

const NAMES = new Set(['I1', 'I2', 'I3', 'O1', 'Cost/unit']);
const CHOSEN = new Set(['I1', 'I2', 'O1', 'Cost/unit']);
const ABS = 'ABS_WEIGHT_RESTRICTIONS';
const VIRTUAL = 'VIRTUAL_WEIGHT_RESTRICTIONS';
const RATIO = 'PRICE_RATIO_RESTRICTIONS';

test.each<[RestrictionKind, string, string | null]>([
  [ABS, 'I1 <= 0', null],
  [VIRTUAL, '0.1 <= O1', null],
  [RATIO, 'I1/I2 >= 2', null],
  [ABS, 'Staf <= 0.05', 'There is no column called Staf.'],
  [ABS, '0.05 >= Staf', 'There is no column called Staf.'],
  [VIRTUAL, 'I3 >= 0.1', 'I3 is not chosen as an input or output.'],
  [RATIO, 'I3/Staf >= 1', 'I3 is not chosen as an input or output. There is no column called Staf.'],
  [RATIO, 'I3/I3 >= 1', 'I3 is not chosen as an input or output.'],
  [ABS, 'I1/I2 <= 5', 'This is a price ratio. Move it to the price ratio restrictions.'],
  [RATIO, 'I1 <= 5', 'This is not a price ratio. Move it to the absolute or virtual restrictions.'],
  [ABS, 'Cost/unit <= 5', "Cost/unit can't be used in a weight restriction, because its name contains a /."],
  [RATIO, 'Cost/unit <= 5', "Cost/unit can't be used in a weight restriction, because its name contains a /."],
  [RATIO, 'Cost/unit/I2 <= 5', 'Cannot parse constraint: Cost/unit/I2 <= 5'],
  [ABS, 'I1 = 2', 'Unexpected constraint type, supported types >= and <='],
  [ABS, '0 <= I1 <= 5', 'Cannot parse constraint: 0 <= I1 <= 5'],
  [ABS, '<= 5', 'Cannot parse constraint: <= 5'],
  [RATIO, 'I1/ <= 5', 'Cannot parse constraint: I1/ <= 5'],
  [ABS, 'I1 >= 1 <= 5', 'Cannot parse constraint: I1 >= 1 <= 5'],
  [ABS, '5 <= 1 >= I1', 'Cannot parse constraint: 5 <= 1 >= I1'],
  [RATIO, 'I1/I2 >= 1 <= 5', 'Cannot parse constraint: I1/I2 >= 1 <= 5'],
  [ABS, 'I1 <= abc', 'Weight restriction <I1 <= abc> needs a number as its bound, not <abc>'],
  [ABS, '5/2 >= I1', 'Weight restriction <5/2 >= I1> needs a number as its bound, not <5/2>'],
  [ABS, 'I1 <= inf', 'Weight restriction <I1 <= inf> needs a finite number as its bound'],
  [ABS, 'I1 <= 1e20', 'The bound of weight restriction <I1 <= 1e20> is too large for the solver: it must be less than 1e+20'],
])('checkRestriction: %s %s', (kind, text, problem) => {
  expect(checkRestriction(text, kind, NAMES, CHOSEN)).toBe(problem);
});

test.each<[RestrictionKind, string, string[], boolean, number]>([
  [ABS, 'I1 <= 5', ['I1'], false, 5],
  [ABS, '5 >= I1', ['I1'], false, 5],
  [VIRTUAL, 'I1 >= -1', ['I1'], true, -1],
  [VIRTUAL, '0.1 <= I1', ['I1'], true, 0.1],
  [RATIO, 'I1 / O1 >= 2', ['I1', 'O1'], true, 2],
  [RATIO, '2 >= I1/O1', ['I1', 'O1'], false, 2],
  // no side names a column
  [ABS, 'Staf <= 5', ['Staf'], false, 5],
  [ABS, '5 <= Staf', ['Staf'], true, 5],
  [ABS, '7 <= 5', ['7'], false, 5],
])('readRestriction: %s %s', (kind, text, categories, isLower, bound) => {
  expect(readRestriction(text, kind, NAMES)).toEqual({ kind, categories, isLower, bound });
});

describe('columns named by a number', () => {
  test('one is told from the bound', () => {
    expect(readRestriction('0.05 >= 1', ABS, new Set(['1', 'O1']))).toEqual({ kind: ABS, categories: ['1'], isLower: false, bound: 0.05 });
  });

  test.each<[RestrictionKind, string, string[], boolean]>([
    [RATIO, 'I1/I2 >= 2020', ['I1', 'I2'], true],
    [RATIO, '2020 <= I1/I2', ['I1', 'I2'], true],
    [RATIO, 'I1/I2 <= 2020', ['I1', 'I2'], false],
    [RATIO, '2020 >= I1/I2', ['I1', 'I2'], false],
    [ABS, 'I1 >= 2020', ['I1'], true],
    [ABS, '2020 <= I1', ['I1'], true],
    [ABS, 'I1 <= 2020', ['I1'], false],
    [ABS, '2020 >= I1', ['I1'], false],
  ])('a bound that is also the name of a column: %s %s', (kind, text, categories, isLower) => {
    const names = new Set(['I1', 'I2', '2020']);
    expect(readRestriction(text, kind, names)).toEqual({ kind, categories, isLower, bound: 2020 });
    for (const chosen of [['I1', 'I2'], ['I1', 'I2', '2020']]) expect(checkRestriction(text, kind, names, new Set(chosen))).toBeNull();
  });

  test.each<[string, string[], string, boolean, number]>([
    ['2020 <= 5', ['I1', '2020'], '2020', false, 5],
    ['5 >= 2020', ['I1', '2020'], '2020', false, 5],
    ['2020 >= 5', ['I1', '2020'], '2020', true, 5],
    ['5 <= 2020', ['I1', '2020'], '2020', true, 5],
    // both sides are columns: the one that is less
    ['2020 <= 5', ['5', '2020'], '2020', false, 5],
    ['2020 >= 5', ['5', '2020'], '5', false, 2020],
  ])('a restriction on one: %s with %j', (text, names, category, isLower, bound) => {
    expect(readRestriction(text, ABS, new Set(names))).toEqual({ kind: ABS, categories: [category], isLower, bound });
  });
});

describe('a column named like the bound of an unknown column', () => {
  const names = new Set(['I1', 'I2', '2020']);

  test.each([['Staf >= 2020', true], ['2020 <= Staf', true], ['Staf <= 2020', false], ['2020 >= Staf', false]])('%s', (text, isLower) => {
    expect(readRestriction(text, ABS, names)).toEqual({ kind: ABS, categories: ['Staf'], isLower, bound: 2020 });
    expect(checkRestriction(text, ABS, names, names)).toBe('There is no column called Staf.');
  });

  test('an unknown ratio', () => {
    expect(checkRestriction('I1/Staf >= 2020', RATIO, names, names)).toBe('There is no column called Staf.');
    // the side that names a column has a bound that is not a number
    expect(checkRestriction('I1 <= many', ABS, names, names)).toBe('Weight restriction <I1 <= many> needs a number as its bound, not <many>');
  });
});

describe('renaming and leaving out use the side that the check reads', () => {
  test.each<[string, string[], string[]]>([
    ['0.05 >= 1', ['1', '2'], ['1']],
    ['1 <= 0.05', ['1', '2'], ['1']],
    ['I1 >= 2020', ['I1', '2020'], ['I1']],
    ['2020 <= I1', ['I1', '2020'], ['I1']],
    ['0.05 >= Staf', ['1'], ['Staf']],
    ['Staf <= many', ['1'], ['Staf']],
    ['Staf >= 1', ['1'], ['Staf']],
    ['Size >= 1 <= 5', ['Size >= 1'], ['Size >= 1']],
    ['0.1 <= I1 <= 5', ['I1'], []],
    ['I1 = 3', ['I1'], []],
  ])('restrictionCategories: %s with %j', (text, names, expected) => {
    expect(restrictionCategories(ABS, text, new Set(names))).toEqual(expected);
  });

  test('restrictionCategories of a price ratio: both, or none if there are not two', () => {
    const names = new Set(['I1', 'I2', '5']);
    expect(restrictionCategories(RATIO, 'I1 / I2 >= 5', names)).toEqual(['I1', 'I2']);
    expect(restrictionCategories(RATIO, 'I1 >= 5', names)).toEqual([]);
    expect(restrictionCategories(RATIO, 'Cost/unit/I2 >= 5', names)).toEqual([]);
  });

  test('renameCategories keeps the bound, the order and repeated restrictions', () => {
    const renamed = (value: string, renames: [string, string][], names: string[] = []) => renameCategories(makeParameters({ [ABS]: value }), renames, names)[ABS];
    expect(renamed('0.05 >= 1; 1 <= 0.05; i1 >= 1; 2 >= 1', [['1', 'Staff'], ['i1', '1']], ['1', 'i1', 'o1'])).toBe('0.05 >= Staff; Staff <= 0.05; 1 >= 1; 2 >= Staff');
    expect(renamed('z <= 1; i1 <= 9; bad; a >= 1; bad; i1 <= x', [['i1', 'b']])).toBe('z <= 1; b <= 9; bad; a >= 1; bad; b <= x');
    for (const line of ['Staf >= 2', '2 <= Staf']) expect(renamed(line, [['2', 'X']], ['I1', '2'])).toBe(line);
  });
});

test('a column with an operator in its name', () => {
  const names = new Set(['Size >= 1', 'O1']);
  expect(checkRestriction('Size >= 1 <= 5', ABS, names, names)).toBeNull();
});

test('a column named like a price ratio', () => {
  const names = new Set(['I1', 'I2', 'I1/I2']);
  expect(checkRestriction('I1/I2 >= 3', RATIO, names, names)).toBeNull();
  expect(checkRestriction('I1/I2 >= 3', ABS, names, names)).toBe("I1/I2 can't be used in a weight restriction, because its name contains a /.");
});

test('the parts of a restriction can be checked without its text', () => {
  const good: Restriction = { kind: RATIO, categories: ['I1', 'I2'], isLower: true, bound: 2 };
  expect(restrictionProblem(good, NAMES, CHOSEN)).toBeNull();
  expect(restrictionProblem({ ...good, categories: ['I1', 'I3'] }, NAMES, CHOSEN)).toBe('I3 is not chosen as an input or output.');
});

test('boundsOf keeps the strictest bounds, the categories with a lower bound first', () => {
  const abs = (category: string, isLower: boolean, bound: number): Restriction => ({ kind: ABS, categories: [category], isLower, bound });
  expect(boundsOf([abs('I1', false, 5), abs('I2', true, 0), abs('I1', false, 7), abs('I1', true, 1), abs('I1', true, 2)])).toEqual([
    { key: { kind: 'category', category: 'I2' }, lower: 0, upper: null },
    { key: { kind: 'category', category: 'I1' }, lower: 2, upper: 5 },
  ]);
  expect(boundsOf([{ kind: RATIO, categories: ['I1', 'I2'], isLower: true, bound: 2 }])).toEqual([
    { key: { kind: 'ratio', numerator: 'I1', denominator: 'I2' }, lower: 2, upper: null },
  ]);
  expect(boundsOf([])).toEqual([]);
});

describe('describeRestrictionProblems', () => {
  const describeAll = (values: Record<string, string>) => describeRestrictionProblems(makeParameters({ INPUT_CATEGORIES: 'I1; I2', OUTPUT_CATEGORIES: 'O1', ...values }), NAMES);

  test('no problems', () => {
    expect(describeAll({})).toBeNull();
    expect(describeAll({ [ABS]: 'I1 <= 5; O1 >= 0', [RATIO]: 'I1/I2 >= 2' })).toBeNull();
  });

  test('one', () => {
    expect(describeAll({ [RATIO]: 'I1/I2 >= 2; I1 >= 2' })).toBe(
      "1 weight restriction can't be used. Correct or delete it, then run again.\n" +
        'Price ratio <I1 >= 2>: This is not a price ratio. Move it to the absolute or virtual restrictions.',
    );
  });

  test('several, in the order written, also a repeated one', () => {
    expect(describeAll({ [VIRTUAL]: 'I3 >= 0.1', [ABS]: 'Staf <= 0.05; I1 <= 5; A <= 1; Staf <= 0.05' })).toBe(
      [
        "4 weight restrictions can't be used. Correct or delete them, then run again.",
        'Absolute <Staf <= 0.05>: There is no column called Staf.',
        'Absolute <A <= 1>: There is no column called A.',
        'Absolute <Staf <= 0.05>: There is no column called Staf.',
        'Virtual <I3 >= 0.1>: I3 is not chosen as an input or output.',
      ].join('\n'),
    );
  });

  test('says nothing until an input and an output are chosen', () => {
    expect(describeAll({ [ABS]: 'Staf <= 0.05', INPUT_CATEGORIES: '' })).toBeNull();
    expect(describeAll({ [ABS]: 'Staf <= 0.05', OUTPUT_CATEGORIES: ' ; ' })).toBeNull();
  });
});

describe('describeUnusableRestrictions', () => {
  const describeAll = (values: Record<string, string>) => describeUnusableRestrictions(makeParameters({ INPUT_CATEGORIES: 'I1; I2', OUTPUT_CATEGORIES: 'O1', ...values }), NAMES);

  test('a message for each, by kind and in the order written, with one full stop after the reason', () => {
    expect(describeAll({ [RATIO]: 'I1/I2 >= 0.1; I1 <= 5', [VIRTUAL]: 'I2 >= 0.1; nonsense', [ABS]: 'Beds <= 1; I1 <= 5' })).toEqual([
      "The weight restriction <Beds <= 1> can't be used: There is no column called Beds. Run stops until it is corrected or deleted.",
      "The weight restriction <nonsense> can't be used: Unexpected constraint type, supported types >= and <=. Run stops until it is corrected or deleted.",
      "The weight restriction <I1 <= 5> can't be used: This is not a price ratio. Move it to the absolute or virtual restrictions. Run stops until it is corrected or deleted.",
    ]);
    expect(describeAll({ [ABS]: 'I1 <= 5' })).toEqual([]);
  });

  test('a column that is not chosen counts only once there are an input and an output', () => {
    expect(describeAll({ [ABS]: 'I3 <= 1' })).toHaveLength(1);
    expect(describeAll({ [ABS]: 'I3 <= 1; Staf <= 1', INPUT_CATEGORIES: '' })).toEqual([
      "The weight restriction <Staf <= 1> can't be used: There is no column called Staf. Run stops until it is corrected or deleted.",
    ]);
  });
});

test('chosenCategories: the inputs and outputs, once there are both', () => {
  expect(chosenCategories(makeParameters({ INPUT_CATEGORIES: 'I1;I2', OUTPUT_CATEGORIES: 'O1' }))).toEqual(new Set(['I1', 'I2', 'O1']));
  expect(chosenCategories(makeParameters({ INPUT_CATEGORIES: 'I1' }))).toBeNull();
  expect(chosenCategories(makeParameters({ OUTPUT_CATEGORIES: 'O1' }))).toBeNull();
});

test('parameterItems keeps the order and repeated items', () => {
  expect(parameterItems('c <= 1;; a <= 1 ; b <= 1; a <= 1;')).toEqual(['c <= 1', 'a <= 1', 'b <= 1', 'a <= 1']);
  expect(parameterItems('')).toEqual([]);
});

test('furtherRatioBounds: every other bound on a ratio with a weakly disposable denominator, in the order typed', () => {
  const ratio = (categories: string[], isLower: boolean, bound: number) => ({ kind: RATIO, categories, isLower, bound }) as const;
  const I1_I2 = ['I1', 'I2'];
  const restrictions = [
    ...([[false, 7], [false, 5], [true, 1], [false, 7], [true, 2], [false, 6], [true, 2]] as const).map(([isLower, bound]) => ratio(I1_I2, isLower, bound)),
    ratio(['I2', 'O1'], false, 3),
  ];
  const key = { kind: 'ratio', numerator: 'I1', denominator: 'I2' };
  expect(furtherRatioBounds(restrictions, new Set(['I2', 'O1']))).toEqual([
    { key, lower: null, upper: 7 },
    { key, lower: 1, upper: null },
    { key, lower: null, upper: 6 },
  ]);
  // the weight of I2 can't be negative
  expect(furtherRatioBounds(restrictions, new Set(['I1', 'O1']))).toEqual([]);
});
