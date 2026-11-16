import { describe, expect, it } from 'vitest';
import {
  mergeTenantKeys,
  normalizeKeysListResponse,
  normalizeTenantsResponse,
  tenantHeaders,
} from './keys';

describe('normalizeKeysListResponse', () => {
  it('acceptsBareArrayFromGateway', () => {
    const rows = [{ id: '1', label: 'a' }];
    expect(normalizeKeysListResponse(rows)).toEqual(rows);
  });

  it('acceptsItemsWrapper', () => {
    const rows = [{ id: '2', label: 'b' }];
    expect(normalizeKeysListResponse({ items: rows })).toEqual(rows);
  });

  it('returnsEmptyForUnexpectedShape', () => {
    expect(normalizeKeysListResponse(null)).toEqual([]);
    expect(normalizeKeysListResponse({})).toEqual([]);
  });
});

// The Keys page used to render only the first 50 keys. Nothing between the API and the table may
// drop rows again.
describe('keys list size', () => {
  const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }));

  it('normalizeKeysListResponse_keepsEveryKeyPastFifty', () => {
    expect(normalizeKeysListResponse(many(120, 'k'))).toHaveLength(120);
    expect(normalizeKeysListResponse({ items: many(120, 'k') })).toHaveLength(120);
  });

  it('mergeTenantKeys_keepsEveryKeyAcrossTenants', () => {
    const tenants = [
      { id: 'a', slug: 'a', name: 'A' },
      { id: 'b', slug: 'b', name: 'B' },
    ];
    expect(mergeTenantKeys(tenants, [many(40, 'a'), many(40, 'b')])).toHaveLength(80);
  });
});

describe('keys across tenants', () => {
  const tenants = [
    { id: 't-default', slug: 'default', name: 'Default Tenant' },
    { id: 't-easy', slug: 'easy', name: 'Easy' },
  ];

  it('mergeTenantKeys_tagsEveryRowWithTheTenantItCameFrom', () => {
    const rows = mergeTenantKeys(tenants, [[{ id: '1' }], [{ id: '2' }, { id: '3' }]]);
    expect(rows.map((r) => [r.id, r.tenantId, r.tenantSlug])).toEqual([
      ['1', 't-default', 'default'],
      ['2', 't-easy', 'easy'],
      ['3', 't-easy', 'easy'],
    ]);
  });

  it('mergeTenantKeys_toleratesATenantWithNoList', () => {
    expect(mergeTenantKeys(tenants, [[{ id: '1' }]])).toHaveLength(1);
  });

  it('tenantHeaders_sendsNothingForTheCallersOwnTenant', () => {
    expect(tenantHeaders('')).toEqual({});
    expect(tenantHeaders(undefined)).toEqual({});
    expect(tenantHeaders('t-easy')).toEqual({ 'X-33pol-Tenant': 't-easy' });
  });

  it('normalizeTenantsResponse_dropsAnythingThatIsNotATenantList', () => {
    expect(normalizeTenantsResponse({ code: 'forbidden' })).toEqual([]);
    expect(normalizeTenantsResponse([{ id: 'a', slug: 's' }, null, {}])).toEqual([{ id: 'a', slug: 's', name: 's' }]);
  });
});
