"""Run a pyDEA CLI job and record every highspy call PuLP makes, so the
exact same call sequence can be replayed in highs-js.

usage: python capture.py params.txt out.json [csv|xlsx] [outdir]
"""
import json, math, os, runpy, sys, time
import numpy as np
import highspy

LOG = []          # one entry per Highs instance: {'ops': [...]}
_ids = {}

def enc(v):
    if isinstance(v, (np.ndarray, list, tuple)):
        return [enc(x) for x in np.asarray(v).tolist()]
    if isinstance(v, (float, np.floating)):
        v = float(v)
        if math.isinf(v):
            return 'inf' if v > 0 else '-inf'
        return v
    if isinstance(v, (np.integer,)):
        return int(v)
    if hasattr(v, 'value') and hasattr(v, 'name'):
        return int(v.value) if not isinstance(v.value, str) else v.name
    return v

def inst(self):
    # id() values are reused after garbage collection, so tag the object
    idx = getattr(self, '_capture_index', None)
    if idx is None:
        idx = len(LOG)
        self._capture_index = idx
        LOG.append({'ops': []})
    return LOG[idx]['ops']

H = highspy.Highs
def wrap(name, argnames):
    orig = getattr(H, name)
    def f(self, *args):
        inst(self).append([name] + [enc(a) for a in args])
        return orig(self, *args)
    setattr(H, name, f)

for n in ['addCols', 'addRows', 'changeCoeff', 'changeRowsBounds',
          'changeColsBounds', 'changeColsCost', 'changeObjectiveSense',
          'changeObjectiveOffset', 'setOptionValue', 'clearSolver',
          'setSolution', 'changeColsIntegrality']:
    wrap(n, None)

_orig_run = H.run
def run(self):
    ops = inst(self)
    t0 = time.perf_counter()
    status = _orig_run(self)
    dt = time.perf_counter() - t0
    sol = self.getSolution()
    basis = self.getBasis()
    info = self.getInfo()
    ops.append(['run', {
        'status': enc(status),
        'modelStatus': int(self.getModelStatus().value) if hasattr(self.getModelStatus(), 'value') else int(self.getModelStatus()),
        'objective': enc(self.getObjectiveValue()),
        'valueValid': bool(sol.value_valid), 'dualValid': bool(sol.dual_valid),
        'colValue': enc(sol.col_value), 'colDual': enc(sol.col_dual),
        'rowValue': enc(sol.row_value), 'rowDual': enc(sol.row_dual),
        'colStatus': [int(s.value) if hasattr(s,'value') else int(s) for s in basis.col_status],
        'rowStatus': [int(s.value) if hasattr(s,'value') else int(s) for s in basis.row_status],
        'iterations': int(info.simplex_iteration_count),
        'seconds': dt,
    }])
    return status
H.run = run

params, out = sys.argv[1], sys.argv[2]
rest = sys.argv[3:]
sys.argv = ['pyDEA.main', params] + rest
t0 = time.perf_counter()
runpy.run_module('pyDEA.main', run_name='__main__')
total = time.perf_counter() - t0
from pyDEA.core.utils import dea_utils
json.dump({'params': params, 'highspy': highspy.__version__ if hasattr(highspy,'__version__') else None,
           'seconds': total, 'reuse_counts': dea_utils.lp_reuse_counts,
           'instances': LOG}, open(out, 'w'))
print('instances', len(LOG), 'runs', sum(1 for i in LOG for o in i['ops'] if o[0]=='run'), 'seconds', round(total,2))
