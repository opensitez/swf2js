import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';

it('exposes a disconnected Flash Socket and reports connection failure asynchronously', () => {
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
  const { Event, EventDispatcher, IOErrorEvent, Socket } = runtime.builtins;
  expect(runtime.packages.net.Socket).toBe(Socket);
  const socket = new Socket();
  expect(socket).toBeInstanceOf(EventDispatcher);
  expect([socket.connected, socket.bytesAvailable, socket.bytesPending]).toEqual([false, 0, 0]);
  expect(() => socket.flush()).toThrow('Socket is not open');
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
