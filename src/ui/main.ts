import type { DeaData, ModelResult, RadialModelSpec } from '../core/index.ts';
import { SolverClient } from './solver-client.ts';

interface Sample {
  title: string;
  inputs: string[];
  outputs: string[];
  data: DeaData;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('run-form');
const runButton = $<HTMLButtonElement>('run');
const cancelButton = $<HTMLButtonElement>('cancel');
const progress = $<HTMLProgressElement>('progress');
const status = $<HTMLSpanElement>('status');
const results = $<HTMLElement>('results');
const sampleSelect = $<HTMLSelectElement>('sample');

const client = new SolverClient();
client.ready.then((version) => {
  $('highs-version').textContent = `HiGHS ${version}`;
  status.textContent = 'Ready.';
});

const samples = new Map<string, Promise<Sample>>();
function loadSample(name: string): Promise<Sample> {
  if (!samples.has(name)) {
    // BASE_URL is the GitHub Pages base path in production builds
    samples.set(name, fetch(`${import.meta.env.BASE_URL}samples/${name}.json`).then((r) => {
      if (!r.ok) throw new Error(`Could not load sample ${name}: ${r.status}`);
      return r.json() as Promise<Sample>;
    }));
  }
  return samples.get(name)!;
}

async function showSampleInfo() {
  const sample = await loadSample(sampleSelect.value);
  $('sample-info').textContent =
    `${sample.title}. Inputs: ${sample.inputs.join(', ')}. Outputs: ${sample.outputs.join(', ')}.`;
}
sampleSelect.addEventListener('change', showSampleInfo);
void showSampleInfo();

function checked(name: string): string[] {
  return [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((i) => i.value);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const sample = await loadSample(sampleSelect.value);
  const formValue = checked('form')[0] as 'envelopment' | 'multiplier';
  const specs: RadialModelSpec[] = [];
  // pyDEA's model order: CRS before VRS, input before output
  for (const rts of checked('rts') as RadialModelSpec['returnsToScale'][]) {
    for (const orientation of checked('orientation') as RadialModelSpec['orientation'][]) {
      specs.push({ orientation, returnsToScale: rts, inputs: sample.inputs, outputs: sample.outputs });
    }
  }
  if (!specs.length) {
    status.textContent = 'Choose at least one returns-to-scale option and one orientation.';
    return;
  }
  runButton.disabled = true;
  cancelButton.disabled = false;
  progress.value = 0;
  status.textContent = 'Solving…';
  try {
    const { results: modelResults, milliseconds } = await client.run(
      { data: sample.data, form: formValue, specs },
      { onProgress: (fraction, label) => ((progress.value = fraction), (status.textContent = label)) },
    );
    progress.value = 1;
    const solves = specs.length * sample.data.dmus.length;
    status.textContent = `Solved ${solves} LPs in ${milliseconds.toFixed(0)} ms.`;
    renderResults(sample, modelResults);
  } catch (error) {
    status.textContent = error instanceof DOMException && error.name === 'AbortError' ? 'Cancelled.' : `Error: ${(error as Error).message}`;
  } finally {
    runButton.disabled = false;
    cancelButton.disabled = true;
  }
});

cancelButton.addEventListener('click', () => client.cancel());

function renderResults(sample: Sample, modelResults: ModelResult[]) {
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  const th = (row: HTMLTableRowElement, text: string) => {
    const cell = document.createElement('th');
    cell.textContent = text;
    row.append(cell);
  };
  th(head, 'DMU');
  for (const r of modelResults) th(head, `${r.spec.orientation} ${r.spec.returnsToScale}`);
  const body = table.createTBody();
  const shown = sample.data.dmus.slice(0, 200);
  for (const dmu of shown) {
    const row = body.insertRow();
    row.insertCell().textContent = dmu;
    for (const r of modelResults) {
      const d = r.dmus[dmu];
      row.insertCell().textContent = d?.efficiency !== undefined ? d.efficiency.toFixed(6) : (d?.status ?? '');
    }
  }
  const caption = table.createCaption();
  caption.textContent =
    `Efficiency scores, ${modelResults[0]?.form} form` +
    (shown.length < sample.data.dmus.length ? ` (first ${shown.length} of ${sample.data.dmus.length} DMUs)` : '');
  results.replaceChildren(table);
}
