import { describe, expect, it } from 'vitest';
import { explainAccessCheck, isPaidProvider } from './refusalCheck';

const key = { id: 'k1', tenantId: 't1', name: 'easy-prod', status: 'active' };

describe('refusal check', () => {
  it('isPaidProvider_isFalseForSelfHosted', () => {
    expect(isPaidProvider('openrouter')).toBe(true);
    expect(isPaidProvider('self-hosted')).toBe(false);
    expect(isPaidProvider(null)).toBe(false);
  });

  it('explainAccessCheck_allowedSelfHostedPassesEveryStep', () => {
    const a = explainAccessCheck(
      { allowed: true, message: 'ok', modelId: 'qwen3', provider: 'self-hosted' },
      key,
      'qwen3',
    );
    expect(a.allowed).toBe(true);
    expect(a.headline).toBe('easy-prod may call qwen3.');
    expect(a.steps.map((s) => s.id)).toEqual([
      'key_not_active',
      'model_not_found',
      'model_not_on_tenant_list',
      'model_not_on_key_list',
      'model_stopped',
    ]);
    expect(a.steps.every((s) => s.state === 'pass')).toBe(true);
  });

  it('explainAccessCheck_paidModelStopsAtTheKeySwitch', () => {
    const a = explainAccessCheck(
      {
        allowed: false,
        reason: 'provider_closed_for_key',
        message: 'This API key is not opened for OpenRouter.',
        modelId: 'openai/gpt-5',
        provider: 'openrouter',
      },
      key,
      'gpt-5',
      { openrouter: 'OpenRouter' },
    );
    expect(a.allowed).toBe(false);
    expect(a.steps.map((s) => [s.id, s.state])).toEqual([
      ['key_not_active', 'pass'],
      ['model_not_found', 'pass'],
      ['provider_closed_for_tenant', 'pass'],
      ['provider_closed_for_key', 'fail'],
      ['model_not_on_tenant_list', 'skipped'],
      ['model_not_on_key_list', 'skipped'],
      ['model_stopped', 'skipped'],
    ]);
    const failed = a.steps[3];
    expect(failed.label).toBe('OpenRouter is open for the key');
    expect(failed.why).toBe('This API key is not opened for OpenRouter.');
    expect(failed.fix.path).toBe('/tenants/t1?key=k1');
    expect(a.steps[2].fix.path).toBe('/tenants/t1?tab=access');
    expect(a.steps[6].fix.path).toBe('/models-and-gpus?model=openai%2Fgpt-5');
    expect(a.headline).toBe('easy-prod is refused gpt-5. This API key is not opened for OpenRouter.');
  });

  it('explainAccessCheck_unknownModelFailsSecondStep', () => {
    const a = explainAccessCheck(
      { allowed: false, reason: 'model_not_found', message: "No model named 'nope' is registered." },
      key,
      'nope',
    );
    expect(a.steps[1]).toMatchObject({ id: 'model_not_found', state: 'fail', fix: { path: '/models-and-gpus' } });
    expect(a.steps.slice(2).every((s) => s.state === 'skipped')).toBe(true);
  });

  it('explainAccessCheck_revokedKeyRefusesFirst', () => {
    const a = explainAccessCheck(
      { allowed: true, message: 'ok', modelId: 'qwen3', provider: 'self-hosted' },
      { ...key, status: 'revoked' },
      'qwen3',
    );
    expect(a.allowed).toBe(false);
    expect(a.steps[0]).toMatchObject({ state: 'fail', why: 'The key is revoked. Inference refuses it before any model check.' });
    expect(a.steps.slice(1).every((s) => s.state === 'skipped')).toBe(true);
  });

  it('explainAccessCheck_unknownReasonAddsTheGatewaysSentence', () => {
    const a = explainAccessCheck(
      { allowed: false, reason: 'something_new', message: 'A new rule refused it.', provider: 'self-hosted' },
      key,
      'qwen3',
    );
    expect(a.steps.filter((s) => s.state === 'fail')).toHaveLength(1);
    expect(a.steps.at(-1)).toMatchObject({ id: 'something_new', state: 'fail', why: 'A new rule refused it.' });
  });
});
