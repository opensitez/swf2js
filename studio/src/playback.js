export function advancePlayhead(scene, frame, steps) {
  const next = frame + steps;
  if (next <= scene.durationFrames) return { frame: next, finished: false };
  if (!scene.loop) return { frame: scene.durationFrames, finished: true };

  const first = scene.startFrame ?? 1;
  const length = scene.durationFrames - first + 1;
  const framesAfterEnd = next - scene.durationFrames - 1;
  return { frame: first + framesAfterEnd % length, finished: false };
}
