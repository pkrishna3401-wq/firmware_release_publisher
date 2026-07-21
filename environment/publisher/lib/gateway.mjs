import { GATEWAY_BASE_URL } from './config.mjs';

export async function fetchCurrentSigningKey() {
  const res = await fetch(`${GATEWAY_BASE_URL}/v1/signing-key/current`);
  if (!res.ok) {
    throw new Error(`GET /v1/signing-key/current failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function submitPublication(descriptor, signature, requestToken) {
  const res = await fetch(`${GATEWAY_BASE_URL}/v1/publications`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ descriptor, signature, request_token: requestToken }),
  });
  const body = await res.json();
  if (!res.ok || body.error) {
    throw new Error(`publication of ${requestToken} was rejected: ${body.error || res.status}`);
  }
  return body;
}
