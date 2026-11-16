import { describe, expect, it } from 'vitest';
import { logLineView } from './logLine';

describe('logLineView', () => {
  it('rewritesAspNetRequestLogLines', () => {
    expect(
      logLineView('RequestLoggingMiddleware', 'HTTP "POST" "/v1/chat/completions" responded 500 in 32.5884 ms'),
    ).toEqual({ source: 'Request log', message: 'POST /v1/chat/completions → 500 in 33 ms' });
    expect(logLineView('RequestLoggingMiddleware', 'HTTP "GET" "/health" responded 503 in 1189.9379 ms').message).toBe(
      'GET /health → 503 in 1.19 s',
    );
  });

  it('leavesOtherLinesAlone', () => {
    expect(logLineView('ModelRouterMiddleware', 'Upstream timed out.')).toEqual({
      source: 'ModelRouterMiddleware',
      message: 'Upstream timed out.',
    });
  });
});
