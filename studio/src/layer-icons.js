// Action buttons show the current visibility or lock state of their layer.
const paths = {
  visible: 'M1 8Q8 -1 15 8Q8 17 1 8ZM10.4 8a2.4 2.4 0 1 0-4.8 0a2.4 2.4 0 1 0 4.8 0Z',
  hidden: 'M2 2l12 12M1 8q2-3 4-4m3-1q4 0 7 5l-2 2M3 10q4 5 9 2',
  locked: 'M3.5 7h9v7h-9zM5 7V5a3 3 0 0 1 6 0v2M8 10v1.5',
  unlocked: 'M3.5 7h9v7h-9zM5 7V5a3 3 0 0 1 5.8-1M8 10v1.5',
};

export function layerIcon(state) {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('width', '14');
  icon.setAttribute('height', '14');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.4');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[state]);
  icon.append(path);
  return icon;
}
