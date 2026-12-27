// Optional local menu assistant. A lease never changes the saved profile.
import { performance } from 'node:perf_hooks';

const durations = new Set([0, 15, 60, 360, 1440]);
export const heartbeatMs = 8000;

export function desktopSession(now = () => performance.now(), notify = () => {}) {
  let lease;
  const stop = () => {
    if (!lease) return;
    lease = undefined;
    notify();
  };
  function active() {
    const t = now();
    if (lease && (t >= lease.expires || t >= lease.heartbeat)) stop();
    return Boolean(lease);
  }
  function snapshot() {
    if (!active()) return { enabled: false };
    return {
      enabled: true,
      remaining: lease.minutes ? Math.max(0, Math.ceil((lease.expires - now()) / 1000)) : null,
    };
  }
  function control({ action, owner, minutes } = {}, frozen) {
    if (action === 'stop') { stop(); return true; }
    if (frozen || typeof owner !== 'string' || !/^[a-f0-9-]{36}$/i.test(owner)) return false;
    if (action === 'start' && durations.has(minutes)) {
      if (active() && lease.owner !== owner) return false;
      lease = { owner, minutes, expires: minutes ? now() + minutes * 60000 : Infinity };
    } else if (action !== 'renew' || !active() || lease.owner !== owner) {
      return false;
    }
    lease.heartbeat = now() + heartbeatMs;
    if (action === 'start') notify();
    return true;
  }
  return { active, snapshot, control, stop };
}
