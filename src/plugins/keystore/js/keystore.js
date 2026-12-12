// Keystore guest module prepared for npm packaging.
import { isNative, invokeNative } from '../../ipc/ipc.js';

export async function keystoreEncrypt(hexPayload) {
  if (!isNative()) {
    throw new Error('Secure key storage is unavailable outside a native Crossweb app');
  }
  if (typeof hexPayload !== 'string' || hexPayload.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hexPayload)) {
    throw new Error('Expected an even-length hexadecimal payload');
  }
  return invokeNative('keystore.encrypt', hexPayload);
}

export async function keystoreDecrypt(encryptedPayload) {
  if (!isNative()) {
    throw new Error('Secure key access is unavailable outside a native Crossweb app');
  }
  return invokeNative('keystore.decrypt', encryptedPayload);
}

export async function keystoreSave(encryptedPayload) {
  if (!isNative()) {
    throw new Error('Secure key storage is unavailable outside a native Crossweb app');
  }
  return invokeNative('keystore.save', encryptedPayload || '');
}

export async function keystoreLoad() {
  if (!isNative()) {
    throw new Error('Secure key storage is unavailable outside a native Crossweb app');
  }
  return invokeNative('keystore.load', '');
}

export async function keystoreHasValue() {
  const result = await keystoreLoad();
  if (result?.ok) return Boolean(result.encrypted);
  if (/^(no saved value|no key stored)$/i.test(result?.msg || '')) return false;
  throw new Error(result?.msg || result?.error || 'Unable to check secure storage');
}

export default { keystoreEncrypt, keystoreDecrypt, keystoreSave, keystoreLoad, keystoreHasValue };
