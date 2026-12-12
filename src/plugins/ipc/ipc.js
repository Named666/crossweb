// IPC helper for plugins.
// Provides `isNative()` and `invokeNative(cmd, payload)` to call the host IPC.

const pending = new Map();
let nativeListenerInstalled = false;

export function isNative() {
  return typeof window !== 'undefined' && window.external && typeof window.external.invoke === 'function';
}

function installListener() {
  if (nativeListenerInstalled || !isNative()) return;
  const prev = window.external.onMessage;
  window.external.onMessage = (id, result) => {
    const entry = pending.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.resolve(result);
      return;
    }
    if (typeof prev === 'function') {
      try { prev(id, result); } catch (e) { /* ignore */ }
    }
  };
  nativeListenerInstalled = true;
}

function generateId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function invokeNative(cmd, payload, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (!isNative()) return reject(new Error('native bridge not available'));
    
    installListener();
    const id = generateId();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('native call timeout'));
    }, timeoutMs);
    pending.set(id, { resolve, timer });
    try {
      window.external.invoke(JSON.stringify({ id, cmd: cmd || '', payload: payload ?? null }));
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

export default { isNative, invokeNative };
