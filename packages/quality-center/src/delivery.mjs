import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function check(ok) {
  if (!ok) throw new Error('交付事件、仓库、候选、基点、实测提交、重跑次数或回执摘要不符');
}

export const deliveryKey = ({repository,runId}) => JSON.stringify(['delivery-binding',repository,runId]);

// Only the explicit digest-checked import writes this separate local receipt.
// Bind the normalized snapshot as well, so re-reading after a partial restore
// cannot lend the original provenance to a changed test result.
export function bindDelivery(snapshot, artifactDigest) {
  const delivery = snapshot?.ci?.delivery;
  check(delivery && !snapshot.dirty && !snapshot.checkoutChanged && snapshot.mode === 'project-report' &&
    snapshot.headSha === delivery.testedSha && snapshot.catalog.repository === delivery.repository &&
    typeof artifactDigest === 'string' && /^[a-f0-9]{64}$/.test(artifactDigest));
  const row = {schemaVersion:1,mode:'delivery-binding',repository:delivery.repository,runId:snapshot.runId,
    runtime:snapshot.runtime,catalogDigest:snapshot.catalogDigest,reportDigest:hash(snapshot),artifactDigest,delivery};
  return {...row,digest:hash(row)};
}

export function readDelivery(record,snapshots) {
  const snapshot = snapshots.find(s=>s.runId === record.runId && s.catalog.repository === record.repository);
  const expected = bindDelivery(snapshot,record.artifactDigest);
  check(isDeepStrictEqual(expected,record));
  return expected;
}
