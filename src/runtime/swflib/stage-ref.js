/** The installed stage, filled in by installStage after the display list exists. */
export const stageRef = {
  current: null,
  defaultPerspective() { return null; },
};

export function isStage(node) {
  return !!node && (node._swoofIsStage === true || node === stageRef.current);
}
