// Executed only by a host supervisor. Resolve configuration from the private local
// reservation, never from the HTTP request. Return only the verified digest.
import {verifyPendingDispatch} from './remediate.mjs';

export async function runVerifyDispatch(argv, options = {}) {
  try {
    const [registry,runId] = argv;
    process.stdout.write(await verifyPendingDispatch(registry,runId,options));
  } catch {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await runVerifyDispatch(process.argv.slice(2));
}
