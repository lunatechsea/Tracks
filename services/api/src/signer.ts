// CloudFront signed URLs for the media distribution. The private key is an SSM
// SecureString written by infra/scripts/generate-cf-signing-key.sh; it's read
// once per container.

import { getSignedUrl } from '@aws-sdk/cloudfront-signer';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

export interface Signer {
  /** A signed https URL for one object key, valid until expiresAt. Query params are signed too. */
  sign(key: string, expiresAt: Date, query?: Record<string, string>): Promise<string>;
}

export function cloudFrontSigner(opts: {
  host: string;
  keyPairId: string;
  privateKeyParam: string;
  ssm?: SSMClient;
}): Signer {
  const ssm = opts.ssm ?? new SSMClient({});
  let privateKey: Promise<string> | undefined;

  const loadKey = () =>
    (privateKey ??= ssm
      .send(new GetParameterCommand({ Name: opts.privateKeyParam, WithDecryption: true }))
      .then((out) => {
        const value = out.Parameter?.Value;
        if (!value) throw new Error(`${opts.privateKeyParam} is empty`);
        return value;
      })
      .catch((err: unknown) => {
        privateKey = undefined; // retry on the next request
        throw err;
      }));

  return {
    async sign(key, expiresAt, query = {}) {
      const url = new URL(`https://${opts.host}/${key.split('/').map(encodeURIComponent).join('/')}`);
      for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
      return getSignedUrl({
        url: url.toString(),
        keyPairId: opts.keyPairId,
        privateKey: await loadKey(),
        dateLessThan: expiresAt.toISOString(),
      });
    },
  };
}
