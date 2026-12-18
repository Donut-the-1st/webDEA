"""Writes reference results from pyDEA for webDEA's tests.

Runs the same pipeline as pyDEA's CLI (read the data, build the models,
solve every DMU) and stores the results at full precision, which the CLI's
csv/xlsx output does not keep.

usage (with pyDEA's environment, pyDEA on PYTHONPATH, from any directory
outside the pyDEA folder, e.g. this repository):
    PYTHONHASHSEED=0 PYTHONPATH=<pyDEA> python scripts/make_fixtures.py params.txt out.json
"""
import json
import math
import os
import subprocess
import sys

import pyDEA

from pyDEA.core.data_processing.parameters import parse_parameters_from_file
from pyDEA.core.data_processing.read_data import (
    construct_input_data_instance, convert_to_dictionary, read_data)
from pyDEA.core.utils.dea_utils import create_params_str
from pyDEA.core.utils.model_builder import build_models


def num(value):
    if value is None:
        return None
    value = float(value)
    if math.isinf(value):
        return 'inf' if value > 0 else '-inf'
    return value


def main(params_file, out_file):
    params = parse_parameters_from_file(params_file)
    categories, xls_data, dmu_name, sheet_name = read_data(
        params.get_parameter_value('DATA_FILE'))
    coefficients, has_same_dmus = convert_to_dictionary(xls_data)
    assert not has_same_dmus
    data = construct_input_data_instance(categories, coefficients)
    names = data.DMU_code_to_user_name
    dmus_in_file_order = [str(names[code]) for code in sorted(
        data.DMU_codes, key=lambda c: int(c.split('_')[1]))]
    models, all_params = build_models(params, data)
    results = []
    for model, model_params in zip(models, all_params):
        solution = model.run()
        per_dmu = {}
        for code in sorted(data.DMU_codes):
            entry = {'status': int(solution.lp_status.get(code, -99))}
            if code in solution.efficiency_scores:
                entry['efficiency'] = num(solution.efficiency_scores[code])
                entry['lambdas'] = {names[c]: num(v) for c, v in
                                    solution.get_lambda_variables(code).items()}
                entry['inputDuals'] = {k: num(v) for k, v in
                                       solution.input_duals.get(code, {}).items()}
                entry['outputDuals'] = {k: num(v) for k, v in
                                        solution.output_duals.get(code, {}).items()}
                if hasattr(solution, 'vrs_duals') and code in solution.vrs_duals:
                    entry['vrsDual'] = num(solution.vrs_duals[code])
            per_dmu[names[code]] = entry
        results.append({
            'model': create_params_str(model_params),
            'orientation': model_params.get_parameter_value('ORIENTATION'),
            'returnsToScale': model_params.get_parameter_value('RETURN_TO_SCALE'),
            'form': model_params.get_parameter_value('DEA_FORM'),
            'dmus': per_dmu,
        })
    # the commit of the pyDEA checkout that was imported, not of the cwd
    pydea_dir = os.path.dirname(os.path.dirname(os.path.abspath(pyDEA.__file__)))
    commit = subprocess.run(['git', 'rev-parse', 'HEAD'], capture_output=True,
                            text=True, cwd=pydea_dir).stdout.strip()
    if not commit:
        sys.exit(f'Could not read the git commit of pyDEA in {pydea_dir}')
    json.dump({
        'source': 'pyDEA ' + commit,
        'parameters': {k: params.get_parameter_value(k) for k in (
            'INPUT_CATEGORIES', 'OUTPUT_CATEGORIES', 'DEA_FORM',
            'RETURN_TO_SCALE', 'ORIENTATION', 'NON_DISCRETIONARY_CATEGORIES',
            'WEAKLY_DISPOSAL_CATEGORIES', 'MAXIMIZE_SLACKS',
            'USE_SUPER_EFFICIENCY', 'MULTIPLIER_MODEL_TOLERANCE')},
        'data': {
            'dmus': dmus_in_file_order,
            'categories': list(categories),
            'values': [[num(data.coefficients[(code, c)]) for c in categories]
                       for code in sorted(data.DMU_codes,
                                          key=lambda c: int(c.split('_')[1]))],
        },
        # pyDEA keeps categories in sets, so the order of LP rows (and so
        # which optimal vertex HiGHS returns) follows string-hash order
        'pyDEACategoryOrder': {'inputs': list(data.input_categories),
                               'outputs': list(data.output_categories)},
        'models': results,
    }, open(out_file, 'w'), indent=1)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
