import { controlDefinitions, defaultControlParameters } from '../../swooflib/control-definitions.js';

function readValue(value, label, depth = 0) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return value;
  if (depth > 16 || !value || typeof value !== 'object') throw new Error(`${label} must be component data`);
  if (Array.isArray(value)) return value.map(item => readValue(item, label, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, readValue(item, label, depth + 1)]));
}

export function readControl(raw, label) {
  if (!Object.hasOwn(controlDefinitions, raw.control)) throw new Error(`${label} has an unsupported control kind`);
  const control = raw.control;
  const parameters = defaultControlParameters(control);
  if (raw.parameters !== undefined && (!raw.parameters || typeof raw.parameters !== 'object' || Array.isArray(raw.parameters))) {
    throw new Error(`${label}.parameters must be an object`);
  }
  for (const [key, value] of Object.entries(raw.parameters ?? {})) {
    const field = `${control} ${key}`;
    if (!Object.hasOwn(parameters, key)) throw new Error(`${field} is not a control parameter`);
    const fallback = parameters[key];
    const xmlProvider = key === 'dataProvider' && ['Menu', 'MenuBar', 'Tree', 'Accordion'].includes(control) && typeof value === 'string' && value.trimStart().startsWith('<');
    const radioData = key === 'data' && control === 'RadioButton' && (Number.isFinite(value) || typeof value === 'boolean');
    if (!xmlProvider && !radioData && (Array.isArray(fallback) ? !Array.isArray(value) : typeof value !== typeof fallback)) {
      throw new Error(`${field} must be ${Array.isArray(fallback) ? 'a list' : typeof fallback}`);
    }
    parameters[key] = readValue(value, field);
  }
  if (parameters.minimum > parameters.maximum) throw new Error('Maximum must be at least the minimum');
  for (const key of ['stepSize', 'snapInterval', 'rowHeight', 'rowCount']) {
    if (key in parameters && !(parameters[key] > 0)) throw new Error(`${key} must be greater than zero`);
  }
  if (parameters.minScrollPosition > parameters.maxScrollPosition) throw new Error('Maximum scroll position must be at least the minimum');
  if (parameters.selectedColor !== undefined && (!Number.isInteger(parameters.selectedColor) || parameters.selectedColor < 0 || parameters.selectedColor > 0xffffff)) throw new Error('Choose an RGB color');
  if (parameters.selectedIndices?.some(index => !Number.isInteger(index) || index < 0)) throw new Error('Selected indices must be nonnegative integers');
  if (parameters.firstDayOfWeek !== undefined && (!Number.isInteger(parameters.firstDayOfWeek) || parameters.firstDayOfWeek < 0 || parameters.firstDayOfWeek > 6)) throw new Error('First day of week must be between 0 and 6');
  const result = { control, parameters };
  if (raw.variable !== undefined && raw.variable !== '') {
    if (typeof raw.variable !== 'string' || !raw.variable.trim()) throw new Error(`${label}.variable must be a variable name`);
    result.variable = raw.variable.trim();
  }
  return result;
}
