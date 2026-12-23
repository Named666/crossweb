import { isNative, invokeNative } from '../../ipc/ipc.js';

export function requestUserAttention() {
  if (!isNative()) return Promise.resolve(false);
  return invokeNative('attention.request', '');
}
