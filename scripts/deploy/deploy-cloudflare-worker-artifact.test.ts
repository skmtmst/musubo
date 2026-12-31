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
    const multiRoutesSource = {
      ...candidate(),
      routes: [
        { pattern: 'z.musubo.jp', custom_domain: true },
        { pattern: 'a.musubo.jp', custom_domain: true },
      ],
    };
    const multiRoutesBuilt = {
      ...candidate(multiRoutesSource),
      routes: [...multiRoutesSource.routes].reverse(),
    };
    Object.freeze(multiRoutesSource.routes);
    Object.freeze(multiRoutesBuilt.routes);
    expect(() => assertWorkerConfig(multiRoutesSource, multiRoutesBuilt)).not.toThrow();
    expect(multiRoutesSource.routes.map((route: { pattern: string }) => route.pattern)).toEqual(['z.musubo.jp', 'a.musubo.jp']);
    expect(multiRoutesBuilt.routes.map((route: { pattern: string }) => route.pattern)).toEqual(['a.musubo.jp', 'z.musubo.jp']);
    const duplicateRoutesBuilt = {
      ...candidate(multiRoutesSource),
      routes: [...multiRoutesSource.routes, multiRoutesSource.routes[0]],
    };
    expect(() => assertWorkerConfig(multiRoutesSource, duplicateRoutesBuilt)).toThrow('worker_route_drift');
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
  it('accepts reordered send_email bindings and allowed addresses without mutating inputs, while rejecting missing, extra, duplicate, or altered entries without exposing values', () => {
    const secretAddressA = 'z-sensitive-sender@example.invalid';
    const secretAddressB = 'a-sensitive-sender@example.invalid';
    const secretDestA = 'z-verified-dest@example.invalid';
    const secretDestB = 'a-verified-dest@example.invalid';
    const withEmail = {
      ...candidate(),
      send_email: [
        {
          name: 'SECOND_EMAIL',
          allowed_sender_addresses: [secretAddressA, secretAddressB],
          allowed_destination_addresses: [secretDestA, secretDestB],
        },
        {
          name: 'EMAIL',
          allowed_sender_addresses: [secretAddressB, secretAddressA],
        },
      ],
    };
    const reorderedEmail = candidate(withEmail);
    reorderedEmail.send_email = [
      {
        name: 'EMAIL',
        allowed_sender_addresses: [secretAddressA, secretAddressB],
      },
      {
        name: 'SECOND_EMAIL',
        allowed_destination_addresses: [secretDestB, secretDestA],
        allowed_sender_addresses: [secretAddressB, secretAddressA],
      },
    ];
    Object.freeze(withEmail.send_email);
    Object.freeze(withEmail.send_email[0].allowed_sender_addresses);
    Object.freeze(withEmail.send_email[0].allowed_destination_addresses);
    Object.freeze(reorderedEmail.send_email);
    Object.freeze(reorderedEmail.send_email[0].allowed_sender_addresses);
    Object.freeze(reorderedEmail.send_email[1].allowed_sender_addresses);
    Object.freeze(reorderedEmail.send_email[1].allowed_destination_addresses);

    expect(() => assertWorkerConfig(withEmail, reorderedEmail)).not.toThrow();
    expect(withEmail.send_email.map((item: { name: string }) => item.name)).toEqual(['SECOND_EMAIL', 'EMAIL']);
    expect(withEmail.send_email[0].allowed_sender_addresses).toEqual([secretAddressA, secretAddressB]);
    expect(reorderedEmail.send_email[1].allowed_destination_addresses).toEqual([secretDestB, secretDestA]);

    const missingAll = candidate(withEmail);
    delete missingAll.send_email;
    const wrongName = candidate(withEmail);
    wrongName.send_email[1].name = 'OTHER';
    const wrongSender = candidate(withEmail);
    wrongSender.send_email[0].allowed_sender_addresses = [secretAddressA, 'other@example.invalid'];
    const fewerSenders = candidate(withEmail);
    fewerSenders.send_email[0].allowed_sender_addresses = [secretAddressA];
    const extraSender = candidate(withEmail);
    extraSender.send_email[0].allowed_sender_addresses = [secretAddressA, secretAddressB, 'extra@example.invalid'];
    const duplicateSenderExtra = candidate(withEmail);
    duplicateSenderExtra.send_email[0].allowed_sender_addresses = [secretAddressA, secretAddressB, secretAddressA];
    const duplicateSenderSameLength = candidate(withEmail);
    duplicateSenderSameLength.send_email[0].allowed_sender_addresses = [secretAddressA, secretAddressA];
    const fewerDestinations = candidate(withEmail);
    fewerDestinations.send_email[0].allowed_destination_addresses = [secretDestA];
    const extraDestination = candidate(withEmail);
    extraDestination.send_email[0].allowed_destination_addresses = [secretDestA, secretDestB, 'extra-dest@example.invalid'];
    const duplicateDestination = candidate(withEmail);
    duplicateDestination.send_email[0].allowed_destination_addresses = [secretDestA, secretDestB, secretDestA];
    const duplicateBinding = candidate(withEmail);
    duplicateBinding.send_email.push(candidate(withEmail.send_email[1]));
    const extraEmail = candidate();
    extraEmail.send_email = [{ name: 'EMAIL', allowed_sender_addresses: [secretAddressA] }];

    const logSpy = vi.spyOn(console, 'log');
    const errSpy = vi.spyOn(console, 'error');
    try {
      for (const bad of [
        missingAll,
        wrongName,
        wrongSender,
        fewerSenders,
        extraSender,
        duplicateSenderExtra,
        duplicateSenderSameLength,
        fewerDestinations,
        extraDestination,
        duplicateDestination,
        duplicateBinding,
        extraEmail,
      ]) {
        let thrown: unknown;
        try {
          assertWorkerConfig(bad === extraEmail ? source : withEmail, bad);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toBe('send_email_drift');
        expect(String(thrown)).not.toContain(secretAddressA);
        expect(String(thrown)).not.toContain(secretAddressB);
        expect(String(thrown)).not.toContain(secretDestA);
        expect(String(thrown)).not.toContain(secretDestB);
      }
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
  it('accepts reordered crons without mutating inputs, while rejecting missing, extra, duplicate, altered, or top-level crons without exposing values', () => {
    const secretSchedule = '17 3 * * *';
    const originalCrons = [...source.triggers.crons, secretSchedule];
    const withCron = { ...candidate(), triggers: { crons: [...originalCrons] } };
    const reordered = candidate(withCron);
    const reversedCrons = [...originalCrons].reverse();
    reordered.triggers.crons = [...reversedCrons];
    Object.freeze(withCron.triggers.crons);
    Object.freeze(reordered.triggers.crons);

    expect(() => assertWorkerConfig(withCron, reordered)).not.toThrow();
    expect(withCron.triggers.crons).toEqual(originalCrons);
    expect(reordered.triggers.crons).toEqual(reversedCrons);

    const missingTriggers = candidate(withCron);
    delete missingTriggers.triggers;
    const droppedOne = candidate(withCron);
    droppedOne.triggers.crons = [...source.triggers.crons];
    const extraOne = candidate(withCron);
    extraOne.triggers.crons = [...withCron.triggers.crons, '19 4 * * *'];
    const duplicateExtra = candidate(withCron);
    duplicateExtra.triggers.crons = [...withCron.triggers.crons, secretSchedule];
    const duplicateSameLength = candidate(withCron);
    duplicateSameLength.triggers.crons = [...source.triggers.crons.slice(0, -1), secretSchedule, secretSchedule];
    const alteredOne = candidate(withCron);
    alteredOne.triggers.crons = [...source.triggers.crons, '19 4 * * *'];
    const topLevelOnly = candidate(withCron);
    delete topLevelOnly.triggers;
    topLevelOnly.crons = [...withCron.triggers.crons];

    for (const bad of [missingTriggers, droppedOne, extraOne, duplicateExtra, duplicateSameLength, alteredOne, topLevelOnly]) {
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
