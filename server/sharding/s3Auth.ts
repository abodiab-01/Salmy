import crypto from 'node:crypto';

export type ObjectStorageAuthConfig =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | {
      type: 's3_sigv4';
      accessKeyId: string;
      secretAccessKey: string;
      region: string;
      service?: string;
      sessionToken?: string;
    };

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

/**
 * Generates AWS Signature Version 4 (SigV4) HTTP headers for S3-compatible object storage
 * (AWS S3, Cloudflare R2, MinIO, Wasabi, Backblaze B2 S3 API, etc.) using Node crypto.
 * Never logs or exposes access keys, secret keys, or session tokens.
 */
export function buildS3SigV4Headers(params: {
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  url: string;
  body?: Buffer;
  contentType?: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service?: string;
  sessionToken?: string;
  now?: Date;
}): Record<string, string> {
  const parsed = new URL(params.url);
  const service = (params.service ?? 's3').trim() || 's3';
  const region = params.region.trim() || 'auto';
  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date());
  const payloadHash = sha256Hex(params.body ?? Buffer.alloc(0));

  const canonicalUri =
    parsed.pathname
      .split('/')
      .map((seg) => {
        try {
          return encodeRfc3986(decodeURIComponent(seg));
        } catch {
          return encodeRfc3986(seg);
        }
      })
      .join('/') || '/';

  const queryEntries: Array<[string, string]> = [];
  parsed.searchParams.forEach((val, key) => {
    queryEntries.push([encodeRfc3986(key), encodeRfc3986(val)]);
  });
  queryEntries.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const canonicalQuery = queryEntries.map(([k, v]) => `${k}=${v}`).join('&');

  const signHeaders: Record<string, string> = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (params.sessionToken) {
    signHeaders['x-amz-security-token'] = params.sessionToken;
  }
  if (params.contentType && params.method === 'PUT') {
    signHeaders['content-type'] = params.contentType;
  }

  const sortedHeaderKeys = Object.keys(signHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${signHeaders[k].trim()}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const output: Record<string, string> = {
    Authorization: authorization,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
  };
  if (params.sessionToken) {
    output['x-amz-security-token'] = params.sessionToken;
  }
  if (params.contentType && params.method === 'PUT') {
    output['Content-Type'] = params.contentType;
  }
  return output;
}

/**
 * Builds authenticated headers for private or public Object Storage HTTP calls.
 */
export function buildObjectStorageHeaders(params: {
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  url: string;
  body?: Buffer;
  contentType?: string;
  contentSha256?: string;
  auth?: ObjectStorageAuthConfig;
}): Record<string, string> {
  const auth = params.auth ?? { type: 'none' };
  const headers: Record<string, string> = {};

  if (auth.type === 's3_sigv4') {
    Object.assign(
      headers,
      buildS3SigV4Headers({
        method: params.method,
        url: params.url,
        body: params.body,
        contentType: params.contentType,
        accessKeyId: auth.accessKeyId,
        secretAccessKey: auth.secretAccessKey,
        region: auth.region,
        service: auth.service,
        sessionToken: auth.sessionToken,
      })
    );
  } else {
    if (params.contentType && params.method === 'PUT') {
      headers['Content-Type'] = params.contentType;
    }
    if (auth.type === 'bearer') {
      headers.Authorization = `Bearer ${auth.token}`;
    }
  }

  if (params.body && params.method === 'PUT') {
    headers['Content-Length'] = String(params.body.length);
  }
  if (params.contentSha256 && params.method === 'PUT') {
    headers['X-Content-SHA256'] = params.contentSha256;
  }

  return headers;
}
