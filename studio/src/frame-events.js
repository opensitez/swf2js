import { controlDefinitions } from '../../swooflib/control-definitions.js';

export const eventActions = {
  play: 'Play', stop: 'Stop', gotoFrame: 'Go to frame', gotoScene: 'Go to scene',
  show: 'Show object', hide: 'Hide object', toggleVisibility: 'Toggle visibility',
  script: 'Run script',
};

/** Actions the event editor offers. Scripts come from SWF import and are not created by hand yet. */
export const authoredEventActions = Object.fromEntries(Object.entries(eventActions).filter(([type]) => type !== 'script'));

export function objectAction(type) {
  return ['show', 'hide', 'toggleVisibility'].includes(type);
}

export function normalizeEvents(events, timeline, project) {
  if (!Array.isArray(events)) throw new Error('Timeline events must be an array');
  const seen = new Set();
  const validFrame = n => Number.isInteger(n) && n >= 1 && n <= timeline.durationFrames;
  return events.map(raw => {
    if (!raw) throw new Error('Unsupported timeline event trigger');
    const event = { trigger: raw.trigger };
    if (!['timelineStart', 'frameEnter'].includes(raw.trigger)) {
      const source = timeline.elements.find(element => element.id === raw.source && element.type === 'control');
      if (!source || !controlDefinitions[source.control]?.events.includes(raw.trigger)) throw new Error('Unsupported control event or source');
      event.source = source.id;
    }
    if (raw.trigger === 'frameEnter') {
      if (!validFrame(raw.frame)) throw new Error(`Event frame must be between 1 and ${timeline.durationFrames}`);
      event.frame = raw.frame;
    }
    const key = event.source ? JSON.stringify([event.source, event.trigger]) : event.frame ?? event.trigger;
    if (seen.has(key)) throw new Error(`Duplicate timeline event at ${key}`);
    seen.add(key);
    if (!Array.isArray(raw.actions) || !raw.actions.length) throw new Error('An event needs at least one action');
    event.actions = raw.actions.map((item, index) => {
      if (!item || typeof item.type !== 'string' || !Object.hasOwn(eventActions, item.type)) throw new Error('Unsupported frame action');
      const action = { type: item.type };
      if (action.type === 'script') {
        if (!project.scripts?.some(script => script.id === item.script)) throw new Error('Missing script for a Run script action');
        action.script = item.script;
        return action;
      }
      if (objectAction(action.type)) {
        if (!timeline.elements.some(el => el.id === item.target)) throw new Error('Choose an object from this timeline');
        action.target = item.target;
      }
      if (action.type === 'gotoFrame' || action.type === 'gotoScene') {
        if (index !== raw.actions.length - 1) throw new Error('Place the jump last so all preceding actions can run');
        if (action.type === 'gotoFrame' && !validFrame(item.target)) throw new Error(`Destination frame must be between 1 and ${timeline.durationFrames}`);
        if (action.type === 'gotoScene' && !project.scenes.some(scene => scene.id === item.target)) throw new Error('Choose a destination scene in this project');
        if (item.play !== undefined && typeof item.play !== 'boolean') throw new Error('Play after jump must be a boolean');
        action.target = item.target;
        if (item.play) action.play = true;
      }
      return action;
    });
    return event;
  }).sort((a, b) => (a.frame ?? 0) - (b.frame ?? 0));
}

// Removing a target also removes instructions that would point to a missing ID.
export function removeEventTargets(timeline, ids, matches, removeSources = false) {
  if (!timeline.events) return;
  for (const event of timeline.events) {
    event.actions = event.actions.filter(action => !matches(action.type) || !ids.has(action.target));
  }
  timeline.events = timeline.events.filter(event => event.actions.length && !(removeSources && ids.has(event.source)));
  if (!timeline.events.length) delete timeline.events;
}

// Track visits per mounted instance. Rendering and authoring never call this on their own.
export function createEventDispatcher() {
  const visits = new Map();
  function reenter(scope) {
    const visit = visits.get(JSON.stringify(scope));
    if (visit) visit.frame = null;
  }
  function tick(contexts) {
    const advanced = new Set();
    for (const ctx of contexts) {
      const key = JSON.stringify(ctx.scope);
      const parent = JSON.stringify(ctx.scope.slice(0, -1));
      if (ctx.repeatOnTick && visits.get(key)?.frame === ctx.frame && advanced.has(parent)) reenter(ctx.scope);
      if (visits.get(key)?.frame !== ctx.frame) advanced.add(key);
    }
  }
  function settle(readTimelines, execute, refresh) {
    const fired = new Set();
    let changed = false;
    for (;;) {
      const contexts = readTimelines();
      const active = new Set(contexts.map(ctx => JSON.stringify(ctx.scope)));
      for (const key of visits.keys()) if (!active.has(key)) visits.delete(key);
      let next;
      for (const ctx of contexts) {
        const key = JSON.stringify(ctx.scope);
        let visit = visits.get(key);
        if (!visit || visit.timeline !== ctx.timeline || visit.exposure !== ctx.exposure) {
          visit = { timeline: ctx.timeline, exposure: ctx.exposure, started: false, frame: null };
          visits.set(key, visit);
        }
        let event;
        if (!visit.started) {
          visit.started = true;
          event = ctx.timeline.events?.find(item => item.trigger === 'timelineStart');
        }
        if (!event && visit.frame !== ctx.frame) {
          visit.frame = ctx.frame;
          event = ctx.timeline.events?.find(item => item.frame === ctx.frame);
        }
        if (event) {
          next = { ctx, event };
          break;
        }
      }
      if (!next) return changed;
      const { ctx, event } = next;
      const key = JSON.stringify([ctx.timeline.id, ctx.scope, ctx.exposure, event.trigger, event.frame]);
      if (fired.has(key)) throw new Error(`Preview paused at ${ctx.timeline.name}, frame ${ctx.frame}: circular frame actions`);
      fired.add(key);
      for (const action of event.actions) execute(action, ctx);
      changed = true;
      refresh();
    }
  }
  return { settle, reenter, tick, reset: () => visits.clear() };
}
