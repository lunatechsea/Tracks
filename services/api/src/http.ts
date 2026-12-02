import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

/** An error the handler turns into a JSON error response. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const forbidden = () => new HttpError(403, 'forbidden', 'You are not a member of this project.');

export function json(status: number, body: unknown): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export function errorResponse(err: HttpError, requestId: string): APIGatewayProxyStructuredResultV2 {
  return json(err.status, { error: { code: err.code, message: err.message, requestId } });
}
