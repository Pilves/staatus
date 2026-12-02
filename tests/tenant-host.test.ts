import { describe, expect, it } from 'vitest';
import { parseHost } from '../lib/tenant/host';
import { isReserved } from '../lib/tenant/reserved';

const ROOT = 'olek.test';

describe('parseHost', () => {
  it('extracts a tenant subdomain', () => {
    expect(parseHost('demo.olek.test', ROOT)).toEqual({
      kind: 'tenant',
      subdomain: 'demo',
    });
  });

  it('is case-insensitive and strips the port', () => {
    expect(parseHost('Demo.Olek.TEST:3000', ROOT)).toEqual({
      kind: 'tenant',
      subdomain: 'demo',
    });
  });

  it('strips a trailing FQDN dot', () => {
    expect(parseHost('demo.olek.test.', ROOT)).toEqual({
      kind: 'tenant',
      subdomain: 'demo',
    });
  });

  it('classifies the apex domain', () => {
    expect(parseHost('olek.test', ROOT)).toEqual({ kind: 'apex' });
    expect(parseHost('www.olek.test', ROOT)).toEqual({ kind: 'apex' });
  });

  it('routes the admin subdomain to admin, not a tenant', () => {
    expect(parseHost('admin.olek.test', ROOT)).toEqual({ kind: 'admin' });
  });

  it('treats other reserved names as apex, never tenants', () => {
    for (const name of ['api', 'app', 'mail', 'health', 'platform', 'static']) {
      expect(parseHost(`${name}.olek.test`, ROOT)).toEqual({ kind: 'apex' });
    }
  });

  it('rejects multi-label subdomains instead of grabbing the leftmost', () => {
    expect(parseHost('a.b.olek.test', ROOT)).toEqual({ kind: 'none' });
  });

  it('rejects hosts outside the root domain', () => {
    expect(parseHost('demo.evil.com', ROOT)).toEqual({ kind: 'none' });
    expect(parseHost('olek.test.evil.com', ROOT)).toEqual({ kind: 'none' });
  });

  it('handles localhost and IPs as apex', () => {
    expect(parseHost('localhost:3000', ROOT)).toEqual({ kind: 'apex' });
    expect(parseHost('127.0.0.1:3000', ROOT)).toEqual({ kind: 'apex' });
    expect(parseHost('[::1]:3000', ROOT)).toEqual({ kind: 'none' });
  });

  it('returns none for empty or missing hosts', () => {
    expect(parseHost(null, ROOT)).toEqual({ kind: 'none' });
    expect(parseHost('', ROOT)).toEqual({ kind: 'none' });
  });
});

describe('isReserved', () => {
  it('flags the reserved list case-insensitively', () => {
    expect(isReserved('admin')).toBe(true);
    expect(isReserved('ADMIN')).toBe(true);
    expect(isReserved('demo')).toBe(false);
  });
});
