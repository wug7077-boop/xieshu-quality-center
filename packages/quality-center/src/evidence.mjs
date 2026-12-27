import { AsyncLocalStorage } from 'node:async_hooks';

// Only the caller can install a trusted policy. Neither a report nor a
// project's catalog selects executable code. Concurrent callers are isolated.
const adapters = new AsyncLocalStorage();
export function withEvidenceAdapter(adapter, operation) {
  if (!adapter || typeof adapter !== 'object' ||
      !['verifyPacked', 'verifyAssertion'].some(key => typeof adapter[key] === 'function')) {
    throw new Error('缺少专项证据校验器');
  }
  return adapters.run(adapter, operation);
}

export const evidenceAdapter = () => adapters.getStore();
