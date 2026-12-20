"""Compares two copies of the reference set, such as tests/reference/pydea
(made on Linux) and the same cases made again with make_reference.py on
another computer, to show whether pyDEA's results depend on the platform.

For each case it compares reference.json value by value (full precision),
the csv files line by line (without line ends, which follow the platform)
and the xlsx files cell by cell. The run date and calculation time on the
Parameters sheet differ on every run and are skipped. Prints each case that
differs and a summary.

usage (pyDEA's environment, for openpyxl):
    python scripts/compare_reference.py tests/reference/pydea <other_dir>
"""
import json
import os
import sys

import openpyxl


def walk(a, b, path, out):
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            out.append(f'{path}: keys {sorted(set(a) ^ set(b))}')
        for k in sorted(set(a) & set(b)):
            walk(a[k], b[k], f'{path}.{k}', out)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f'{path}: {len(a)} items vs {len(b)}')
            return
        for i, (x, y) in enumerate(zip(a, b)):
            walk(x, y, f'{path}[{i}]', out)
    elif a != b:
        out.append(f'{path}: {a!r} vs {b!r}')


def read_lines(path):
    # the csv files are written in the platform's encoding
    for encoding in ('utf-8', 'cp1252'):
        try:
            with open(path, encoding=encoding, newline='') as f:
                return f.read().splitlines()
        except UnicodeDecodeError:
            continue
    raise ValueError(f'cannot decode {path}')


def compare_case(first, second):
    out = []
    with open(os.path.join(first, 'reference.json'), encoding='utf-8') as f:
        a = json.load(f)
    with open(os.path.join(second, 'reference.json'), encoding='utf-8') as f:
        b = json.load(f)
    walk(a, b, '', out)
    folder = os.path.join(first, 'result')
    if os.path.isdir(folder):
        for name in sorted(os.listdir(folder)):
            other = os.path.join(second, 'result', name)
            if not os.path.exists(other):
                out.append(f'{name}: missing')
                continue
            x, y = read_lines(os.path.join(folder, name)), read_lines(other)
            if name == 'Parameters.csv':
                x, y = x[3:], y[3:]
            if x != y:
                out.append(f'{name}: lines differ')
    xlsx = os.path.join(first, 'result.xlsx')
    if os.path.exists(xlsx):
        wa = openpyxl.load_workbook(xlsx)
        wb = openpyxl.load_workbook(os.path.join(second, 'result.xlsx'))
        if wa.sheetnames != wb.sheetnames:
            out.append(f'xlsx sheets {wa.sheetnames} vs {wb.sheetnames}')
        else:
            for sheet in wa.sheetnames:
                ra = list(wa[sheet].iter_rows(values_only=True))
                rb = list(wb[sheet].iter_rows(values_only=True))
                if sheet == 'Parameters':
                    ra, rb = ra[2:], rb[2:]
                if ra != rb:
                    out.append(f'xlsx sheet {sheet} differs')
    return out


def main(first, second):
    differing = 0
    cases = sorted(os.listdir(first))
    for case in cases:
        out = compare_case(os.path.join(first, case), os.path.join(second, case))
        if out:
            differing += 1
            print(case)
            for line in out[:10]:
                print('   ', line)
    print(f'{len(cases)} cases, {differing} differ')


if __name__ == '__main__':
    main(*sys.argv[1:3])
