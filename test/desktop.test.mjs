import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { desktopSession, heartbeatMs } from '../src/desktop.mjs';

test('Turbo is opt-in and cannot resume from a stale heartbeat', () => {
  let time = 0;
  const state = desktopSession(() => time);
  const owner = randomUUID();
  const start = { owner, action: 'start', minutes: 0 };
  assert.equal(state.active(), false);
  assert.equal(state.control(start, true), false);
  assert.equal(state.control({ ...start, minutes: -1 }), false);
  assert.equal(state.control(start), true);
  assert.equal(state.snapshot().remaining, null);
  assert.equal(state.control({ action: 'renew', owner: randomUUID() }), false);
  time += heartbeatMs - 1;
  assert.equal(state.control({ action: 'renew', owner }), true);
  time += heartbeatMs;
  assert.equal(state.active(), false);
  assert.equal(state.control({ action: 'renew', owner }), false);
  assert.equal(state.control(start), true);
  assert.equal(state.control({ action: 'stop' }), true);
  assert.equal(state.active(), false);
});

test('renewal does not extend a timed session', () => {
  let time = 0;
  const state = desktopSession(() => time);
  const owner = randomUUID();
  assert.ok(state.control({ action: 'start', owner, minutes: 15 }));
  assert.equal(state.snapshot().remaining, 900);
  for (time = 5000; time < 900000; time += 5000) {
    assert.ok(state.control({ action: 'renew', owner }));
  }
  assert.equal(state.active(), false);
});

test('Turbo sends changes only on start, stop and expiry', () => {
  let time = 0;
  let changes = 0;
  const session = desktopSession(() => time, () => changes++);
  const owner = randomUUID();
  const start = { owner, action: 'start', minutes: 60 };
  assert.ok(session.control(start));
  assert.ok(!session.control({ ...start, owner: randomUUID() }));
  assert.ok(session.control({ action: 'renew', owner }));
  assert.equal(changes, 1);
  time += heartbeatMs;
  assert.ok(!session.active());
  session.stop();
  assert.equal(changes, 2);
});
