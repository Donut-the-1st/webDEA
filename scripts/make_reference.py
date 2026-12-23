"""Writes one case of webDEA's reference set from pyDEA.

Runs pyDEA's own CLI routine (RunMethodTerminal) on a parameter file and
keeps three things:

- reference.json: every solution at full precision (the CLI's csv output
  has 6 decimals), with peel-the-onion ranks, returns-to-scale
  classification, numerical warnings, and any error pyDEA reported;
- result.xlsx: the xlsx file pyDEA's CLI writes;
- result/: the folder of csv files pyDEA's CLI writes.

The data file is copied into a temporary working directory and DATA_FILE
is set to its bare name, so the files written do not depend on where
pyDEA lives. pyDEA's pickles and log go to that directory too, so nothing
is written inside the pyDEA folder.

usage (pyDEA's environment, pyDEA on PYTHONPATH):
    PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=<pyDEA> \
        python scripts/make_reference.py <pyDEA> case.txt out_dir

In case.txt, DATA_FILE is either `<pyDEA>/...` (`<pyDEA>` stands for the
pyDEA folder) or a path relative to case.txt.
"""
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import traceback

import pyDEA
from pyDEA.core.data_processing.parameters import (
    VALID_PARAM_NAMES, parse_parameters_from_file)
from pyDEA.core.data_processing.read_data import category_text
from pyDEA.core.utils.run_routine import RunMethodTerminal

FORMAT_VERSION = 3


def num(value):
    ''' JSON-safe float: inf and nan as strings. '''
    if value is None:
        return None
    value = float(value)
    if math.isinf(value):
        return 'inf' if value > 0 else '-inf'
    if math.isnan(value):
        return 'nan'
    return value


def plain(value):
    ''' A DMU name or category as pyDEA holds it: an int, a float or a
        string. '''
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return num(value)
    return str(value)


def key(value):
    ''' A DMU name or category as a JSON object key, spelled the way
        JavaScript's String() spells the value plain() writes (1.0 -> "1"),
        so that webDEA can look names up by String(name). '''
    value = plain(value)
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def describe_model(model_str):
    ''' Splits a model string from create_params_str (plus " second
        phase") into its parts. '''
    phase = 2 if model_str.endswith(' second phase') else 1
    text = model_str[:-len(' second phase')] if phase == 2 else model_str
    measure = 'radial'
    if text.startswith('SBM '):
        measure = 'SBM'
        text = text[len('SBM '):]
    orientation_part, rts = [part.strip() for part in text.split(',')]
    if orientation_part == 'non-oriented':
        orientation = 'non'
    else:
        orientation = orientation_part[:-len(' orientation')]
    return {'measure': measure, 'orientation': orientation,
            'returnsToScale': rts, 'phase': phase}


def dump_solution(solution, model_str, ranks):
    data = solution._input_data
    names = data.DMU_code_to_user_name
    dmus = []
    for code in data.DMU_codes_in_added_order:
        entry = {'name': plain(names[code]),
                 'status': int(solution.lp_status.get(code, -99))}
        if code in solution.efficiency_scores:
            entry['efficiency'] = num(solution.efficiency_scores[code])
            entry['lambdas'] = {key(names[c]): num(v) for c, v in
                                solution.get_lambda_variables(code).items()}
            entry['inputDuals'] = {key(k): num(v) for k, v in
                                   solution.input_duals.get(code, {}).items()}
            entry['outputDuals'] = {key(k): num(v) for k, v in
                                    solution.output_duals.get(code, {}).items()}
            vrs_duals = getattr(solution, 'vrs_duals', None)
            if vrs_duals is not None and code in vrs_duals:
                entry['vrsDual'] = num(vrs_duals[code])
            entry['efficient'] = bool(solution.is_efficient(code))
        if solution.return_to_scale and code in solution.return_to_scale:
            entry['rtsClassification'] = solution.return_to_scale[code]
        warnings = solution.get_numerical_warnings(code)
        if warnings:
            entry['warnings'] = list(warnings)
        if ranks is not None:
            entry['onionRank'] = ranks[code]
            within = getattr(ranks, 'super_efficiency', None)
            if within is not None and code in within:
                value = within[code]
                entry['superEfficiencyWithinTier'] = (
                    value if isinstance(value, str) else num(value))
        dmus.append(entry)
    result = {'model': model_str}
    result.update(describe_model(model_str))
    result['solutionType'] = type(solution).__name__
    if getattr(solution, 'vrs_duals', None) is not None:
        result['rtsLabel'] = solution.rts_label
    result['dmus'] = dmus
    return result


class CapturingRun(RunMethodTerminal):
    ''' pyDEA's CLI routine, keeping the solutions and errors. '''

    def __init__(self, params):
        super().__init__(params, '', 'xlsx', '')
        self.errors = []
        self.warnings = []
        self.categories = None
        self.solutions = None
        self.input_data = None

    def get_categories(self):
        self.categories = super().get_categories()
        return self.categories

    def show_error(self, message):
        self.errors.append(str(message))

    def show_warning(self, message):
        self.warnings.append(str(message))

    def post_process_solutions(self, solutions, params, param_strs,
                               all_ranks, run_date, total_seconds):
        self.solutions = [
            dump_solution(solution, param_strs[i],
                          all_ranks[i] if all_ranks else None)
            for i, solution in enumerate(solutions)]
        if solutions:
            self.input_data = solutions[0]._input_data
        # the files pyDEA's CLI writes, once as xlsx and once as csv
        for output_file in ('result.xlsx', 'result.csv'):
            params.update_parameter('OUTPUT_FILE', output_file)
            super().post_process_solutions(solutions, params, param_strs,
                                           all_ranks, run_date,
                                           total_seconds)


def pydea_commit(pydea_dir):
    commit = subprocess.run(['git', 'rev-parse', 'HEAD'],
                            capture_output=True, text=True,
                            cwd=pydea_dir).stdout.strip()
    if not commit:
        sys.exit('Could not read the git commit of pyDEA in ' + pydea_dir)
    return commit


def main(pydea_dir, case_file, out_dir):
    pydea_dir = os.path.abspath(pydea_dir)
    imported = os.path.dirname(os.path.dirname(os.path.abspath(
        pyDEA.__file__)))
    if os.path.realpath(imported) != os.path.realpath(pydea_dir):
        sys.exit('pyDEA was imported from {0}, not {1}'.format(
            imported, pydea_dir))
    hash_seed = os.environ.get('PYTHONHASHSEED')
    if not hash_seed:
        sys.exit('Set PYTHONHASHSEED (the reference set uses 0)')
    case_file = os.path.abspath(case_file)
    out_dir = os.path.abspath(out_dir)
    params = parse_parameters_from_file(case_file)
    # as parsed from the case file, before the overrides below
    case_parameters = {name: params.get_parameter_value(name)
                       for name in VALID_PARAM_NAMES}
    data_path = params.get_parameter_value('DATA_FILE')
    if data_path.startswith('<pyDEA>'):
        data_path = pydea_dir + data_path[len('<pyDEA>'):]
    else:  # relative to the case file
        data_path = os.path.join(os.path.dirname(case_file), data_path)
    work_dir = tempfile.mkdtemp(prefix='webdea-reference-')
    old_cwd = os.getcwd()
    try:
        shutil.copy(data_path, work_dir)
        params.update_parameter('DATA_FILE', os.path.basename(data_path))
        os.chdir(work_dir)
        run = CapturingRun(params)
        crash = None
        try:
            run.run(params)
        except Exception as excinfo:  # pyDEA's CLI lets these escape
            crash = {'type': type(excinfo).__name__,
                     'message': str(excinfo),
                     'traceback': traceback.format_exc().splitlines()[-3:]}
        os.makedirs(out_dir, exist_ok=True)
        for name in ('result.xlsx', 'result'):
            target = os.path.join(out_dir, name)
            if os.path.isdir(target):
                shutil.rmtree(target)
            elif os.path.exists(target):
                os.remove(target)
            source = os.path.join(work_dir, name)
            if os.path.isdir(source):
                shutil.copytree(source, target)
            elif os.path.exists(source):
                shutil.copy(source, target)
        reference = {
            'format': FORMAT_VERSION,
            'source': 'pyDEA ' + pydea_commit(pydea_dir),
            'pythonHashSeed': hash_seed,
            'case': os.path.splitext(os.path.basename(case_file))[0],
            'parameters': case_parameters,
            # what the run used instead (see the module docstring)
            'overrides': {'DATA_FILE': os.path.basename(data_path),
                          'OUTPUT_FILE': ['result.xlsx', 'result.csv']},
            'errors': run.errors,
            # warnings the run showed and went on (DMUs left out because of
            # missing values)
            'warnings': run.warnings,
            'crash': crash,
        }
        if run.input_data is not None:
            data = run.input_data
            codes = data.DMU_codes_in_added_order
            # the data the models used: without the DMUs and unused
            # categories left out because of missing values
            categories = [c for c in run.categories
                          if not codes or (codes[0], category_text(c)) in
                          data.coefficients]
            reference['data'] = {
                'dmus': [plain(data.DMU_code_to_user_name[c])
                         for c in codes],
                'categories': [plain(c) for c in categories],
                'values': [[num(data.coefficients[(c, category_text(cat))])
                            for cat in categories] for c in codes],
            }
            reference['leftOutDmus'] = [
                [plain(dmu), [plain(c) for c in missing]]
                for dmu, missing in data.left_out_dmus]
            if data.missing_values:
                # MISSING_VALUES = dummy values: the values pyDEA coded, in
                # the order of the data; 'data' holds the dummy values
                reference['missingValues'] = [
                    [plain(data.DMU_code_to_user_name[c]), plain(cat)]
                    for c in codes for cat in categories
                    if data.is_missing(c, category_text(cat))]
            # pyDEA keeps categories in sets; this is the hash order
            # PYTHONHASHSEED gave
            reference['pyDEACategoryOrder'] = {
                'inputs': [plain(c) for c in data.input_categories],
                'outputs': [plain(c) for c in data.output_categories],
            }
            reference['models'] = run.solutions
        with open(os.path.join(out_dir, 'reference.json'), 'w',
                  encoding='utf-8', newline='\n') as out:
            json.dump(reference, out, indent=1, ensure_ascii=False)
            out.write('\n')
    finally:
        os.chdir(old_cwd)
        shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
