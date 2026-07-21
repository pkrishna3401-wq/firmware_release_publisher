import { requestTokenFor } from './config.mjs';
import { findPublication, recordPublication } from './db.mjs';
import { submitPublication } from './gateway.mjs';
import { canonicalDescriptor, signDetached } from './signing.mjs';

export async function publishBundle(con, signingKey, bundle) {
  const bundleId = bundle.bundle_id;
  const requestToken = requestTokenFor(bundleId);

  const already = await findPublication(con, bundleId);
  if (already) {
    return {
      bundleId,
      keyId: already.key_id,
      publicationId: already.publication_id,
      requestToken: already.request_token,
      status: already.status,
    };
  }

  const descriptor = canonicalDescriptor(
    bundleId,
    Number(bundle.artifact_count),
    Number(bundle.total_bytes)
  );
  const signature = signDetached(Buffer.from(descriptor, 'utf8'));
  const receipt = await submitPublication(descriptor, signature, requestToken);

  await recordPublication(con, {
    bundleId,
    requestToken,
    publicationId: receipt.publication_id,
    keyId: signingKey.key_id,
    status: receipt.status,
  });

  return {
    bundleId,
    keyId: signingKey.key_id,
    publicationId: receipt.publication_id,
    requestToken,
    status: receipt.status,
  };
}

export function formatPublicationLines(published) {
  return [
    `BUNDLE ${published.bundleId} SIGNED KEY=${published.keyId}`,
    `BUNDLE ${published.bundleId} PUBLISHED RECEIPT=${published.publicationId} ` +
    `TOKEN=${published.requestToken} STATUS=${published.status}`,
  ];
}
