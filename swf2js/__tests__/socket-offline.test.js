import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

it.each(['Socket', 'XMLSocket'])('exposes a disconnected Flash %s and reports connection failure asynchronously', className => {
  const timers = new Map();
  let nextTimer = 0;
  const runtime = runInNewContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, {
    setTimeout(callback) {
      const id = nextTimer++;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
  });
  const { Event, EventDispatcher, IOErrorEvent } = runtime.builtins;
  const SocketClass = runtime.packages.net[className];
  expect(SocketClass).toBe(runtime.builtins[className]);
  const socket = new SocketClass();
  expect(socket).toBeInstanceOf(EventDispatcher);
  expect(socket.connected).toBe(false);
  if (className === 'Socket') {
    expect([socket.bytesAvailable, socket.bytesPending]).toEqual([0, 0]);
    expect(() => socket.flush()).toThrow('Socket is not open');
  } else {
    expect(() => socket.send('<message/>')).toThrow('Socket is not open');
  }
  const events = [];
  for (const type of [Event.CONNECT, Event.CLOSE, IOErrorEvent.IO_ERROR]) {
    socket.addEventListener(type, event => events.push(event));
  }
  socket.connect('example.invalid', 1234);
  const firstFailure = timers.get(0);
  socket.connect('example.invalid', 1234);
  firstFailure();
  expect(events).toEqual([]);
  expect(timers.size).toBe(1);
  const currentFailure = timers.get(1);
  timers.delete(1);
  currentFailure();
  expect(events).toHaveLength(1);
  expect(events[0]).toBeInstanceOf(IOErrorEvent);
  expect(events[0].target).toBe(socket);
  expect(socket.connected).toBe(false);

  socket.connect('example.invalid', 1234);
  const canceledFailure = timers.get(2);
  socket.close();
  canceledFailure();
  expect(timers.size).toBe(0);
  expect(events).toHaveLength(1);
});

it('builds the XML trace message used during Capture startup', () => {
  const runtime = runInNewContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`);
  const { XMLNode } = runtime.packages.xml;
  const { DataEvent, TextEvent } = runtime.packages.events;
  const message = new XMLNode(1, null);
  message.attributes.state = 1;
  message.attributes.cmd = 'trace';
  message.nodeName = 'message';
  message.appendChild(new XMLNode(3, 'A < B'));
  expect(message.firstChild.parentNode).toBe(message);
  const event = new DataEvent(DataEvent.DATA, false, false, String(message));
  expect(event).toBeInstanceOf(TextEvent);
  expect(event.clone().data).toBe('<message state="1" cmd="trace">A &lt; B</message>');
});
