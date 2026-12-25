/**
 * pyDEA's parameters file (pyDEA/core/data_processing/parameters.py): every
 * reference case's file reads to the parameters pyDEA read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { DeaError, makeParameters, PARAMETER_NAMES } from '../src/core/index.ts';
import { dataFileName, formatParameters, matchDataFile, parseParameters, readParametersFile, unsavableParameters } from '../src/io/index.ts';
import { REFERENCE_ROOT, loadReference, referenceCases } from './reference.ts';

describe('parameters file', () => {
  test.each(referenceCases())('%s: reads the parameters pyDEA read', (name) => {
    const file = path.join(REFERENCE_ROOT, 'cases', `${name}.txt`);
    expect(readParametersFile(file, fs.readFileSync(file))).toEqual(loadReference(name).parameters);
  });

  test('writes one line per parameter in pyDEA\'s order, and reads it back', () => {
    const params = makeParameters({ DATA_FILE: 'data.csv', INPUT_CATEGORIES: 'a; b', ABS_WEIGHT_RESTRICTIONS: 'a >= 0.1; b <= 2' });
    const text = formatParameters(params);
    expect(text.split('\n')).toHaveLength(PARAMETER_NAMES.length + 1);
    expect(text.startsWith('<DATA_FILE> {data.csv}\n<INPUT_CATEGORIES> {a; b}\n<OUTPUT_CATEGORIES> {}\n')).toBe(true);
    expect(parseParameters(text)).toEqual(params);
  });

  test('values the file can\'t hold are found', () => {
    expect(unsavableParameters(makeParameters({ INPUT_CATEGORIES: 'I1;I2', ABS_WEIGHT_RESTRICTIONS: 'I1 <= 0.5; I2 >= 1', DATA_FILE: 'a } b.csv' }))).toEqual([]);
    expect(unsavableParameters(makeParameters({ INPUT_CATEGORIES: '# Doctors;Nurses', OUTPUT_CATEGORIES: 'Out\nput', DATA_FILE: 'data#1.csv' })).sort()).toEqual(['OUTPUT_CATEGORIES']);
    // a # after a } in the value starts a comment
    expect(unsavableParameters(makeParameters({ INPUT_CATEGORIES: 'a}#b', OUTPUT_CATEGORIES: 'a#b}', DATA_FILE: 'a{b}{#c}.csv' }))).toEqual(['INPUT_CATEGORIES']);
  });

  test('a value that starts with a space is found', () => {
    const params = makeParameters({ DATA_FILE: ' data.csv', INPUT_CATEGORIES: 'I1 ', OUTPUT_CATEGORIES: ' O1' });
    expect(unsavableParameters(params).sort()).toEqual(['DATA_FILE', 'OUTPUT_CATEGORIES']);
    expect(parseParameters(formatParameters(params)).DATA_FILE).toBe('');
  });

  test('values with # read back as saved', () => {
    const params = makeParameters({
      DATA_FILE: 'data #1.csv',
      OUTPUT_FILE: '#result.xlsx',
      INPUT_CATEGORIES: '# Doctors;Nurses',
      OUTPUT_CATEGORIES: 'Patients #',
      CATEGORICAL_CATEGORY: 'a#b',
      ABS_WEIGHT_RESTRICTIONS: 'I1 <= 5; I2 <= 7 # note',
      VIRTUAL_WEIGHT_RESTRICTIONS: '# Doctors >= 0.1',
      PRICE_RATIO_RESTRICTIONS: '# Doctors/Nurses >= 2',
    });
    expect(parseParameters(formatParameters(params))).toEqual(params);
    expect(unsavableParameters(params)).toEqual([]);
  });

  // the values pyDEA 4eba62b reads
  test.each([
    ['{# Doctors;Nurses}', '# Doctors;Nurses'],
    ['{a#b} # note {c}', 'a#b'],
    ['{v}#<MODEL_TYPE> {w}', 'v'],
    ['{v} # }', 'v'],
    ['{v} # {', 'v'],
    ['{} # {yes}', ''],
    ['{x # y}', 'x # y'],
    // a brace that is never closed does not protect a #
    ['{x # note', ''],
    // pairs of braces after the first protect a # too
    ['{v} x {#c}', 'v} x {#c'],
    ['{}{#}', '}{#'],
    ['{v} x # {#c}', 'v'],
  ])('a comment starts outside the braces: %s', (text, value) => {
    const params = parseParameters(`<DEA_FORM> {env}\n<OUTPUT_FILE> ${text}\n`);
    expect(params).toEqual(makeParameters({ DEA_FORM: 'env', OUTPUT_FILE: value }));
  });

  test('comments, unknown and repeated names, spaces', () => {
    const params = parseParameters(
      [
        '# a comment',
        '<DEA_FORM> {env} # the form',
        '<UNKNOWN> {x}',
        '<ORIENTATION>   {input}',
        '<ORIENTATION> {output}',
        '<RETURN_TO_SCALE> { VRS}',
        '<MODEL_TYPE> {}',
        '<INPUT_CATEGORIES> {a#b}',
        '\t<OUTPUT_CATEGORIES>{c; d }  ',
      ].join('\r\n'),
    );
    expect(params.DEA_FORM).toBe('env');
    // a repeated name keeps the last value
    expect(params.ORIENTATION).toBe('output');
    // a value must be empty or start with a non-space character
    expect(params.RETURN_TO_SCALE).toBe('');
    // '#' starts no comment inside a value
    expect(params.INPUT_CATEGORIES).toBe('a#b');
    expect(params.OUTPUT_CATEGORIES).toBe('c; d ');
  });

  test('a value runs to the last closing brace on its line, as in pyDEA', () => {
    const params = parseParameters('<DEA_FORM> {env} <ORIENTATION> {input}\n');
    expect(params.DEA_FORM).toBe('env} <ORIENTATION> {input');
    expect(params.ORIENTATION).toBe('');
  });

  test('a line may end with \\r alone, as Python reads text files', () => {
    const params = parseParameters('<DEA_FORM> {env}\r<ORIENTATION> {input}\r');
    expect(params.DEA_FORM).toBe('env');
    expect(params.ORIENTATION).toBe('input');
  });

  test('a file without any valid parameter', () => {
    expect(() => parseParameters('nothing here\n<UNKNOWN> {x}\n', 'params.txt')).toThrow(
      new DeaError('File params.txt does not contain any valid parameter values'),
    );
  });

  test('DATA_FILE names the data file the user is asked for', () => {
    const params = makeParameters({ DATA_FILE: 'C:\\Users\\me\\data\\Book1.xlsx' });
    expect(dataFileName(params)).toBe('Book1.xlsx');
    expect(dataFileName(makeParameters({ DATA_FILE: '/home/me/x.csv' }))).toBe('x.csv');
    expect(dataFileName(makeParameters({}))).toBe('');
    const files = [{ name: 'other.csv' }, { name: 'book1.XLSX' }];
    expect(matchDataFile(params, files)).toBe(files[1]);
    expect(matchDataFile(params, [...files, { name: 'Book1.xlsx' }])?.name).toBe('Book1.xlsx');
    expect(matchDataFile(makeParameters({ DATA_FILE: 'none.csv' }), files)).toBeUndefined();
  });
});
