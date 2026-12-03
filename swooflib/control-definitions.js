// Flash component names are shared by SWF import, the authoring palette and the player.
// Parameters use the names scripts use on an mx.controls instance.
const choices = ['Item 1', 'Item 2', 'Item 3'];
const range = { minimum: 0, maximum: 100, value: 0 };
const date = { selectedDate: '', firstDayOfWeek: 0, dayNames: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] };

function control(label, width, height, parameters, events = ['change']) {
  return { label, width, height, parameters: { ...parameters, enabled: true, visible: true }, events };
}

export const controlDefinitions = {
  Button: control('Button', 100, 30, { label: 'Button', labelPlacement: 'right', icon: '', toggle: false, selected: false }, ['click']),
  CheckBox: control('Checkbox', 130, 26, { label: 'Checkbox', labelPlacement: 'right', selected: false }, ['click']),
  RadioButton: control('Radio button', 140, 26, { label: 'Option', groupName: 'radioGroup', data: '', selected: false, labelPlacement: 'right' }, ['click']),
  ComboBox: control('Combo box', 152, 28, { labels: choices, data: [], selectedIndex: 0, editable: false, rowCount: 5 }),
  List: control('List', 152, 84, { labels: choices, data: [], selectedIndex: 0, multipleSelection: false, selectedIndices: [], rowHeight: 22 }),
  TextInput: control('Text input', 160, 28, { text: '', editable: true, password: false, maxChars: 0, restrict: '' }, ['change', 'enter']),
  TextArea: control('Text area', 200, 84, { text: '', editable: true, html: false, wordWrap: true }),
  NumericStepper: control('Numeric stepper', 96, 28, { ...range, stepSize: 1 }),
  Slider: control('Slider', 152, 28, { ...range, snapInterval: 1, direction: 'horizontal' }),
  ScrollBar: control('Scroll bar', 20, 112, { scrollTargetName: '', horizontal: false, minScrollPosition: 0, maxScrollPosition: 100, scrollPosition: 0 }, ['scroll']),
  ScrollPane: control('Scroll pane', 200, 110, { contentPath: '', hScrollPolicy: 'auto', vScrollPolicy: 'auto' }, ['scroll']),
  ProgressBar: control('Progress bar', 180, 24, { mode: 'manual', source: '', direction: 'right', label: '%3%%', percentComplete: 0 }, ['progress', 'complete']),
  Label: control('Label', 120, 24, { text: 'Label', html: false, autoSize: false }, []),
  DataGrid: control('Data grid', 225, 110, { columns: ['Name', 'Value'], dataProvider: [{ Name: 'Item 1', Value: '1' }, { Name: 'Item 2', Value: '2' }], selectedIndex: -1 }),
  TileList: control('Tile list', 192, 90, { dataProvider: choices, selectedIndex: -1 }),
  ColorPicker: control('Color picker', 50, 28, { selectedColor: 0x336699 }),
  Window: control('Window', 220, 130, { title: 'Window', closeButton: true, contentPath: '' }, ['click', 'close']),
  Alert: control('Alert', 200, 100, { title: 'Alert', text: 'Message', closeButton: true, contentPath: '' }, ['click', 'close']),
  Menu: control('Menu', 140, 84, { labels: choices, dataProvider: [], selectedIndex: -1 }),
  MenuBar: control('Menu bar', 210, 28, { labels: ['File', 'Edit', 'View'], dataProvider: [], selectedIndex: -1 }),
  Tree: control('Tree', 160, 94, { labels: choices, dataProvider: [], selectedIndex: -1 }),
  Accordion: control('Accordion', 180, 104, { labels: choices, dataProvider: [], selectedIndex: 0 }),
  DateChooser: control('Date chooser', 220, 180, date),
  DateField: control('Date field', 144, 28, date),
  Loader: control('Loader', 164, 96, { contentPath: '', autoLoad: true, scaleContent: true }, ['complete']),
};
export const CONTROL_KINDS = Object.keys(controlDefinitions);

export function defaultControlParameters(kind) {
  return structuredClone(controlDefinitions[kind].parameters);
}
