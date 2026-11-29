import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { AVM1_RUNTIME_STUB, transpileAvm1 } from '../transpiler/avm1/avm1-transpiler.js';

function mount(url = 'https://games.example.test/index.html') {
  const pending = [];
  const sandbox = createContext({ URL, location: new URL(url), setTimeout: callback => pending.push(callback) });
  const runtime = runInContext(`${SWFLIB_SOURCE}\n__swoof_swflib;`, sandbox);
  return { runtime, sandbox, drain() { while (pending.length) pending.shift()(); } };
}

it('delivers AMF snapshots asynchronously to the assigned AS3 client and reports typed status', () => {
  const { runtime, drain } = mount();
  const { LocalConnection, StatusEvent, AsyncErrorEvent } = runtime.builtins;
  expect(runtime.packages.net.LocalConnection).toBe(LocalConnection);
  expect(runtime.packages.events.StatusEvent).toBe(StatusEvent);
  const calls = [];
  class Client {
    receive(message, alias) { calls.push([this, message.label, message === alias, message === message.self]); }
    fail() { throw new Error('client failure'); }
  }
  const receiver = new LocalConnection();
  const sender = new LocalConnection();
  receiver.client = new Client();
  receiver.connect('messages');
  expect(receiver.domain).toBe('games.example.test');
  expect(() => sender.connect('messages')).toThrow(/already in use/);
  const status = [], errors = [];
  sender.addEventListener(StatusEvent.STATUS, event => status.push([event instanceof StatusEvent, event.level]));
  receiver.addEventListener(AsyncErrorEvent.ASYNC_ERROR, event => errors.push(event.error.message));
  const message = { label: 'before' };
  message.self = message;
  sender.send('GAMES.EXAMPLE.TEST:messages', 'receive', message, message);
  message.label = 'after';
  sender.send('messages', 'fail');
  expect(calls).toEqual([]);
  expect(status).toEqual([]);
  drain();
  expect(calls).toEqual([[receiver.client, 'before', true, true]]);
  expect(errors).toEqual(['client failure']);
  expect(status).toEqual([[true, 'status'], [true, 'status']]);
});

it('separates page registries, validates names and payloads, and keeps queued calls off replacement connections', () => {
  const { runtime, drain } = mount();
  const { LocalConnection } = runtime.builtins;
  const otherPage = mount();
  const receiver = new LocalConnection(), sender = new LocalConnection(), replacement = new LocalConnection();
  const levels = [], invoked = [];
  sender.addEventListener('status', event => levels.push(event.level));
  receiver.client = { get getter() { invoked.push('getter'); return () => {}; }, call() { invoked.push('receiver'); } };
  receiver.connect('_channel');
  expect(() => receiver.connect('another')).toThrow(/already in use/);
  expect(() => replacement.connect('other.example.test:channel')).toThrow(/colon/);
  expect(() => sender.send('_channel', 'constructor')).toThrow(/Restricted/);
  expect(() => sender.send('_channel', 'call', 'x'.repeat(41000))).toThrow(/40 KiB/);
  sender.send('_channel', 'getter');
  sender.send('other.example.test:channel', 'call');
  drain();
  expect(levels).toEqual(['error', 'error']);
  expect(invoked).toEqual([]);
  sender.send('_channel', 'call');
  receiver.close();
  replacement.client = { call() { invoked.push('replacement'); } };
  replacement.connect('_channel');
  new otherPage.runtime.builtins.LocalConnection().connect('_channel');
  drain();
  expect(invoked).toEqual([]);
  expect(levels.at(-1)).toBe('error');
  sender.send('_channel', 'call');
  drain();
  expect(invoked).toEqual(['replacement']);
});

it('shares AVM1-created registrations with AS3 and supports legacy callbacks and results', () => {
  const { runtime, sandbox, drain } = mount('file:///game/index.html');
  const push = [...Buffer.from([0, ...Buffer.from('receiver'), 0, 7, 0, 0, 0, 0, 0]), ...Buffer.from('LocalConnection'), 0];
  const js = transpileAvm1(Uint8Array.from([0x96, push.length, 0, ...push, 0x40, 0x1d, 0]));
  const receiver = runInContext(`${AVM1_RUNTIME_STUB}\n(function () { ${js} }).call(root);\nroot.receiver;`, sandbox);
  const sender = new runtime.builtins.LocalConnection();
  const legacySender = new runtime.Avm1LocalConnection();
  const status = [], results = [], domains = [];
  sender.addEventListener('status', event => status.push(event.level));
  legacySender.onStatus = event => status.push(event.level);
  receiver.read = value => results.push(value);
  receiver.allowDomain = host => { domains.push(host); return false; };
  expect(receiver.domain()).toBe('localhost');
  expect(receiver.connect('_legacy')).toBe(true);
  expect(legacySender.connect('_legacy')).toBe(false);
  sender.send('_legacy', 'read', 'denied');
  drain();
  receiver.allowDomain = () => true;
  expect(legacySender.send('_legacy', 'read', 'legacy')).toBe(true);
  expect(legacySender.send('_missing', 'read')).toBe(true);
  expect(legacySender.send('_legacy', 'onStatus')).toBe(false);
  sender.send('_legacy', 'read', 'modern');
  drain();
  expect(domains).toEqual(['localhost']);
  expect(status).toEqual(['error', 'status', 'error', 'status']);
  expect(results).toEqual(['legacy', 'modern']);
});

it('requires distinct authorization for a sender from an insecure or different domain', () => {
  const { runtime, sandbox, drain } = mount();
  const { LocalConnection } = runtime.builtins;
  const receiver = new LocalConnection();
  const calls = [], levels = [];
  receiver.client = { receive: value => calls.push(value) };
  receiver.connect('_insecure');
  sandbox.location = new URL('http://sender.example.test/index.html');
  const sender = new LocalConnection();
  sender.addEventListener('status', event => levels.push(event.level));
  receiver.allowDomain('*');
  sender.send('_insecure', 'receive', 'denied');
  drain();
  receiver.allowInsecureDomain('sender.example.test');
  sender.send('_insecure', 'receive', 'allowed');
  drain();
  expect(levels).toEqual(['error', 'status']);
  expect(calls).toEqual(['allowed']);
});
