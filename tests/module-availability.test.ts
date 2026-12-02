import { afterEach, describe, expect, it, vi } from 'vitest';
import { moduleAvailable } from '../lib/modules/availability';
import { requireModuleAccess } from '../lib/modules/access';

afterEach(() => vi.unstubAllEnvs());

describe('Tasks deployment gate', () => {
  it('admits only the configured development root and never request-derived hosts', () => {
    vi.stubEnv('SELF_HOSTED_TASKS', '0');
    for (const root of ['', 'staatus.work', 'example.com', 'dev.olek.app', 'olek.app.example.com']) {
      vi.stubEnv('APP_ROOT_DOMAIN', root);
      expect(moduleAvailable('tasks')).toBe(false);
      expect(moduleAvailable('scheduling')).toBe(true);
      expect(requireModuleAccess('tasks')).toEqual({ error: 'module_disabled' });
    }
    vi.stubEnv('APP_ROOT_DOMAIN', '  OLEK.APP  ');
    expect(moduleAvailable('tasks')).toBe(true);
    expect(requireModuleAccess('tasks')).toBeNull();
  });

  it('offers Tasks to opted-in self-hosts and keeps hosted production closed even with that flag', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SELF_HOSTED_TASKS', '1');
    for (const root of ['', 'staatus.work', 'STAATUS.WORK.', 'demo.staatus.work', 'dev.olek.app']) {
      vi.stubEnv('APP_ROOT_DOMAIN', root);
      expect(moduleAvailable('tasks')).toBe(false);
    }
    vi.stubEnv('APP_ROOT_DOMAIN', 'shifts.example.org');
    expect(moduleAvailable('tasks')).toBe(true);
    vi.stubEnv('SELF_HOSTED_TASKS', '0');
    expect(moduleAvailable('tasks')).toBe(false);
  });


});
