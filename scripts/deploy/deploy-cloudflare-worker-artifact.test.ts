import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { unstable_readConfig } from 'wrangler';
import { assertWorkerConfig, workerArtifactPath } from './production/artifacts.js';

const source = unstable_readConfig({ config: 'apps/worker/wrangler.toml' });
const stagingSource = unstable_readConfig({ config: 'apps/worker/wrangler.staging.toml' });
const candidate = (base: unknown = source) => JSON.parse(JSON.stringify(base));

describe('production Worker generated artifact safety', () => {
  it('derives the Vite artifact path from the canonical worker name, including renames', () => {
    expect(workerArtifactPath(source.name)).toBe(`apps/worker/dist/${source.name.replaceAll('-', '_')}/wrangler.json`);
    expect(workerArtifactPath('new-worker')).toBe('apps/worker/dist/new_worker/wrangler.json');
    expect(() => workerArtifactPath('../escape')).toThrow();
  });
  it('accepts the existing production settings without changing workers_dev', () => {
    expect(() => assertWorkerConfig(source, candidate())).not.toThrow();
    expect(() => assertWorkerConfig(stagingSource, candidate(stagingSource))).not.toThrow();
    const reordered = candidate(); reordered.routes = reordered.routes.map((route: Record<string, unknown>) => Object.fromEntries(Object.entries(route).reverse()));
    expect(() => assertWorkerConfig(source, reordered)).not.toThrow();
    expect(source.workers_dev).toBe(true);
  });
  it.each(['workers_dev', 'preview_urls', 'routes', 'name'])('rejects generated %s drift', key => {
    const built = candidate();
    built[key] = key === 'routes' ? [{ pattern: 'unexpected.invalid', custom_domain: true }] : key === 'name' ? 'wrong' : false;
    expect(() => assertWorkerConfig(source, built)).toThrow();
  });
  it.each(['nodejs_compat', 'global_fetch_strictly_public'])('rejects a missing %s flag', flag => {
    const built = candidate();
    built.compatibility_flags = built.compatibility_flags.filter((value: string) => value !== flag);
    expect(() => assertWorkerConfig(source, built)).toThrow();
  });
  it.each([['d1_databases', 'database_name'], ['d1_databases', 'database_id'], ['r2_buckets', 'bucket_name']])('rejects a wrong production %s %s', (collection, field) => {
    const built = candidate();
    built[collection][0][field] = 'staging';
    expect(() => assertWorkerConfig(source, built)).toThrow();
  });
  it('rejects extra/missing bindings and deploys only the verified generated config', () => {
    for (const collection of ['d1_databases', 'r2_buckets']) {
      const built = candidate();
      built[collection].push({ ...built[collection][0], binding: 'UNEXPECTED' });
      expect(() => assertWorkerConfig(source, built)).toThrow();
    }
    const workflow = readFileSync('.github/workflows/deploy-cloudflare-worker.yml', 'utf8');
    expect(workflow).toContain('production/run.ts deploy-worker');
    expect(workflow.indexOf('production/run.ts worker-artifact')).toBeLessThan(workflow.indexOf('production/run.ts deploy-worker'));
  });
  it('rejects send_email drift including missing, altered, or unexpected bindings without exposing values', () => {
    const secretAddress = 'sensitive-sender@example.invalid';
    const withEmail = {
      ...candidate(),
      send_email: [{ name: 'EMAIL', allowed_sender_addresses: [secretAddress] }],
    };
    expect(() => assertWorkerConfig(withEmail, candidate(withEmail))).not.toThrow();

    const missingAll = candidate(withEmail);
    delete missingAll.send_email;
    const wrongName = candidate(withEmail);
    wrongName.send_email = [{ name: 'OTHER', allowed_sender_addresses: [secretAddress] }];
    const wrongSender = candidate(withEmail);
    wrongSender.send_email = [{ name: 'EMAIL', allowed_sender_addresses: ['other@example.invalid'] }];
    const extraEmail = candidate();
    extraEmail.send_email = [{ name: 'EMAIL', allowed_sender_addresses: [secretAddress] }];

    const logSpy = vi.spyOn(console, 'log');
    const errSpy = vi.spyOn(console, 'error');
    try {
      for (const bad of [missingAll, wrongName, wrongSender, extraEmail]) {
        let thrown: unknown;
        try {
          assertWorkerConfig(bad === extraEmail ? source : withEmail, bad);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toBe('send_email_drift');
        expect(String(thrown)).not.toContain(secretAddress);
      }
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
  it('rejects crons drift including missing triggers, altered schedules, extra crons, or top-level crons without exposing values', () => {
    const secretSchedule = '17 3 * * *';
    const withCron = { ...candidate(), triggers: { crons: [...source.triggers.crons, secretSchedule] } };
    expect(() => assertWorkerConfig(withCron, candidate(withCron))).not.toThrow();

    const missingTriggers = candidate(withCron);
    delete missingTriggers.triggers;
    const droppedOne = candidate(withCron);
    droppedOne.triggers.crons = source.triggers.crons;
    const alteredOne = candidate(withCron);
    alteredOne.triggers.crons = [...source.triggers.crons, '19 4 * * *'];
    const reordered = candidate(withCron);
    reordered.triggers.crons = [...withCron.triggers.crons].reverse();
    const topLevelOnly = candidate(withCron);
    delete topLevelOnly.triggers;
    topLevelOnly.crons = withCron.triggers.crons;

    for (const bad of [missingTriggers, droppedOne, alteredOne, reordered, topLevelOnly]) {
      let thrown: unknown;
      try {
        assertWorkerConfig(withCron, bad);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe('cron_drift');
      expect(String(thrown)).not.toContain(secretSchedule);
    }
  });
  it('rejects vars drift before and after release stamping while allowing only valid stamped keys without exposing values', () => {
    const sensitiveValue = 'canary-config-value-never-logged-98765';
    const withSensitiveVar = {
      ...candidate(),
      vars: { ...source.vars, CONTACT_EMAIL: sensitiveValue },
    };
    expect(() => assertWorkerConfig(withSensitiveVar, candidate(withSensitiveVar))).not.toThrow();

    const missingVars = candidate(withSensitiveVar);
    delete missingVars.vars;
    const droppedVar = candidate(withSensitiveVar);
    delete droppedVar.vars.CONTACT_EMAIL;
    const alteredVar = candidate(withSensitiveVar);
    alteredVar.vars.CONTACT_EMAIL = 'tampered@example.invalid';
    const extraPreStamp = candidate(withSensitiveVar);
    extraPreStamp.vars.BUILD_GIT_COMMIT = 'a'.repeat(40);

    for (const bad of [missingVars, droppedVar, alteredVar, extraPreStamp]) {
      let thrown: unknown;
      try {
        assertWorkerConfig(withSensitiveVar, bad);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe('vars_drift');
      expect(String(thrown)).not.toContain(sensitiveValue);
      expect(String(thrown)).not.toContain('CONTACT_EMAIL');
    }

    const stamped = candidate(withSensitiveVar);
    stamped.vars = {
      ...stamped.vars,
      ADMIN_ORIGIN: 'https://admin.musubo.jp',
      ADMIN_ALLOW_CROSS_SITE: 'false',
      WORKER_URL: 'https://api.musubo.jp',
      BUILD_GIT_COMMIT: 'a'.repeat(40),
      BUILD_VERSION: '0.24.0',
      BUILD_RELEASED_AT: '2026-12-31T00:00:00.000Z',
    };
    expect(() => assertWorkerConfig(withSensitiveVar, stamped, { allowStampedVars: true })).not.toThrow();

    const stampedDroppedSourceKey = JSON.parse(JSON.stringify(stamped));
    delete stampedDroppedSourceKey.vars.CONTACT_EMAIL;
    const stampedWrongOrigin = JSON.parse(JSON.stringify(stamped));
    stampedWrongOrigin.vars.ADMIN_ORIGIN = 'https://stg-admin.musubo.jp';
    const stampedUnexpectedKey = JSON.parse(JSON.stringify(stamped));
    stampedUnexpectedKey.vars.UNEXPECTED_FLAG = 'true';
    const stampedEmptyCommit = JSON.parse(JSON.stringify(stamped));
    stampedEmptyCommit.vars.BUILD_GIT_COMMIT = '';

    for (const bad of [stampedDroppedSourceKey, stampedWrongOrigin, stampedUnexpectedKey, stampedEmptyCommit]) {
      let thrown: unknown;
      try {
        assertWorkerConfig(withSensitiveVar, bad, { allowStampedVars: true });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe('vars_drift');
      expect(String(thrown)).not.toContain(sensitiveValue);
    }
  });
});
