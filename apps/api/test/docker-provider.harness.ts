/**
 * The Docker provider with real containers (ADR-018 D5.3 to D5.7, Proposed; step S7a). Starts PostgreSQL 16.16 from
 * the pinned image that must already be on this machine (allowPull is off, so nothing is downloaded); runs no
 * migration. Run only with vitest.harness.config.ts: it is not part of `npm test`.
 *
 * Every test takes a snapshot of the containers, volumes and images of the engine before it starts and compares it
 * afterwards, so that anything the provider left behind, and anything of the person who owns this machine that it
 * touched, shows up. The harness itself removes only a container that its own provider created, found by id and
 * by the label that it reads back.
 */
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { DisposableRefused } from '../../../packages/db/src/disposable-policy';
import { DOCKER_IMAGE, DOCKER_LABEL_KEY } from '../../../packages/db/src/docker-policy';
import { DockerServerError, defaultDockerDeps, execIn, handleOf, startDockerPostgres, startDockerPostgresWith, type DockerServer } from '../../../packages/db/src/docker-provider';

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60_000, windowsHide: true });
const list = (...args: string[]) => docker(...args).split('\n').map((line) => line.trim()).filter((line) => line !== '').sort();

/** What exists in the engine now. Compared as sorted lists of ids and names. */
const snapshot = () => ({
  containers: list('ps', '-aq', '--no-trunc'),
  volumes: list('volume', 'ls', '-q'),
  images: [...new Set(list('images', '-q', '--no-trunc'))],
});

/** The parts of `docker inspect` that these tests read. */
interface Inspected {
  Mounts: unknown[];
  Config: { Labels: Record<string, string> };
  HostConfig: { Binds: string[] | null; Tmpfs: Record<string, string>; Privileged: boolean };
  NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[]> };
}

const inspectOne = (id: string) => (JSON.parse(docker('inspect', id)) as Inspected[])[0]!;

async function query<T extends pg.QueryResultRow>(url: string, sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

/** 'ok', or the SQLSTATE of the refused login. */
async function login(url: string): Promise<string> {
  try {
    await query(url, 'SELECT 1');
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? (err as Error).message;
  }
}

const withPassword = (url: string, password: string) => {
  const parsed = new URL(url);
  parsed.password = password;
  return parsed.toString();
};

describe('a real container', () => {
  it('DKH-01 starts a server that is what the checks say it is, works, and leaves nothing behind when stopped', async () => {
    const before = snapshot();
    let server: DockerServer | undefined;
    try {
      server = await startDockerPostgres({ allowPull: false });
      const { identity } = server;

      expect(identity.serverVersionNum).toBe('160016');
      expect(identity.containerId).toMatch(/^[0-9a-f]{64}$/);
      expect(identity.image).toBe(DOCKER_IMAGE);
      expect(identity.hostPort).toBeGreaterThan(0);
      expect(identity.databases).toEqual(['postgres', 'template0', 'template1']);
      expect(identity.appRoleExists).toBe(false);

      // The container as the engine describes it, read here and not by the provider.
      const container = inspectOne(identity.containerId);
      expect(container.Mounts).toEqual([]);
      expect(container.HostConfig.Binds ?? []).toEqual([]);
      expect(Object.keys(container.HostConfig.Tmpfs)).toContain(identity.dataDirectory);
      expect(container.HostConfig.Privileged).toBe(false);
      const binding = container.NetworkSettings.Ports['5432/tcp'];
      expect(binding).toHaveLength(1);
      expect(binding?.[0]?.HostIp).toBe('127.0.0.1');
      expect(Number(binding?.[0]?.HostPort)).toBe(identity.hostPort);
      expect(container.Config.Labels[DOCKER_LABEL_KEY]).toMatch(/^[0-9a-f]{16}$/);
      // Its own container only, and not a volume, a second container or an image more.
      const during = snapshot();
      expect(during.containers.filter((id) => !before.containers.includes(id))).toEqual([identity.containerId]);
      expect(during.volumes).toEqual(before.volumes);
      expect(during.images).toEqual(before.images);

      // The server works, over TCP from the host, in a database that this provider made.
      await server.createDatabase('lsc_test_dockerharness');
      const url = server.adminUrl('lsc_test_dockerharness');
      expect((await query<{ db: string; v: string }>(url, "SELECT current_database() AS db, current_setting('server_version_num') AS v"))[0]).toEqual({ db: 'lsc_test_dockerharness', v: '160016' });

      // A wrong password is refused by the server (SQLSTATE 28P01), independently of the provider's own control.
      expect(await login(withPassword(url, 'not-the-password'))).toBe('28P01');
      expect(await login(url)).toBe('ok');

      // Names the provider did not make, or may not make, are refused.
      expect(() => server!.adminUrl('postgres')).toThrow(expect.objectContaining({ code: 'UNKNOWN_DATABASE' }));
      await expect(server.createDatabase('role')).rejects.toMatchObject({ code: 'INVALID_DATABASE_NAME' });
      await expect(server.createDatabase('lsc_test_a"; DROP DATABASE postgres; --')).rejects.toMatchObject({ code: 'INVALID_DATABASE_NAME' });
    } finally {
      if (server) await server.stop();
    }

    expect(snapshot()).toEqual(before);
    const stopped = server!;
    await stopped.stop(); // the same outcome again
    expect(() => stopped.adminUrl('lsc_test_dockerharness')).toThrow(expect.objectContaining({ code: 'STOPPED' }));
    await expect(stopped.createDatabase('lsc_test_dockerharness2')).rejects.toBeInstanceOf(DockerServerError);
  }, 180_000);

  it('DKH-02 a container that cannot be removed is reported as CLEANUP_FAILED, stays for a person to deal with, and nothing else is touched', async () => {
    const before = snapshot();
    const real = defaultDockerDeps();
    let server: DockerServer | undefined;
    let containerId: string | undefined;
    try {
      // The only change to the real engine: `docker rm` fails, as if the daemon refused it.
      server = await startDockerPostgresWith(
        {
          ...real,
          docker: async (args, env) => {
            if (args[0] === 'rm') throw new DockerServerError('COMMAND_FAILED', 'docker rm: stand-in refusal');
            return real.docker(args, env);
          },
        },
        { allowPull: false },
      );
      containerId = server.identity.containerId;
      await expect(server.stop()).rejects.toMatchObject({ code: 'CLEANUP_FAILED' });
      // It said so because it is true: the container is still there.
      expect(list('ps', '-aq', '--no-trunc')).toContain(containerId);
      await expect(server.stop()).rejects.toMatchObject({ code: 'CLEANUP_FAILED' });
    } finally {
      // The harness removes only the container its own provider made in this test: the one of the server it got, or,
      // when the start failed before it got one, a container that did not exist at the snapshot and that carries the
      // label and the name of the provider. Each is read back before it is removed; nothing else is touched.
      const mine = containerId ? [containerId] : list('ps', '-aq', '--no-trunc').filter((id) => !before.containers.includes(id));
      for (const id of mine) {
        const label = docker('inspect', id, '--format', `{{index .Config.Labels "${DOCKER_LABEL_KEY}"}}`).trim();
        const name = docker('inspect', id, '--format', '{{.Name}}').trim();
        expect(label).toMatch(/^[0-9a-f]{16}$/);
        expect(name).toBe(`/lsc-disposable-${label}`);
        docker('rm', '-f', id);
      }
    }
    expect(snapshot()).toEqual(before);
  }, 180_000);

  it('DKH-04 the cluster sorts and encodes like the Windows provider, and a command runs in the container only through the checked handle', async () => {
    const before = snapshot();
    let server: DockerServer | undefined;
    try {
      server = await startDockerPostgres({ allowPull: false });
      await server.createDatabase('lsc_test_dockerharness4');
      const url = server.adminUrl('lsc_test_dockerharness4');

      // initdb --locale=C -E UTF8, read from the server and from a query that depends on the collation.
      const [settings] = await query<{ c: string; e: string }>(
        url,
        "SELECT (SELECT datcollate FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()) AS c, current_setting('server_encoding') AS e",
      );
      expect(settings).toEqual({ c: 'C', e: 'UTF8' });
      const [sorted] = await query<{ s: string }>(url, "SELECT string_agg(x, ',' ORDER BY x) AS s FROM (VALUES ('b'), ('B'), ('a'), ('A'), ('_'), ('1')) AS t(x)");
      expect(sorted!.s).toBe('1,A,B,_,a,b');

      // The handle is plain data, and a command run through it works in the container of this run.
      const handle = handleOf(server.identity);
      expect(JSON.parse(JSON.stringify(handle))).toEqual(handle);
      expect(handle.nonce).toBe(server.identity.nonce);
      expect((await execIn(handle, ['sh', '-c', 'echo checked > /tmp/dkh04 && cat /tmp/dkh04'])).trim()).toBe('checked');
      expect((await execIn(handle, ['rm', '-f', '/tmp/dkh04'])).trim()).toBe('');

      // Another nonce or another system identifier: nothing is run.
      await expect(execIn({ ...handle, nonce: '0'.repeat(16) }, ['touch', '/tmp/dkh04-no'])).rejects.toMatchObject({ code: 'IDENTITY_MISMATCH' });
      await expect(execIn({ ...handle, systemIdentifier: '1' }, ['touch', '/tmp/dkh04-no'])).rejects.toMatchObject({ code: 'IDENTITY_MISMATCH' });
      expect(docker('exec', handle.containerId, 'sh', '-c', 'ls /tmp/dkh04-no 2>&1 || true')).toContain('No such file');
    } finally {
      if (server) await server.stop();
    }
    expect(snapshot()).toEqual(before);
  }, 180_000);

  it('DKH-03 an environment, a platform or a context outside the policy is refused before anything is created', async () => {
    const before = snapshot();
    const real = defaultDockerDeps();

    await expect(startDockerPostgresWith({ ...real, env: { ...real.env, PGHOST: 'localhost' } })).rejects.toBeInstanceOf(DisposableRefused);
    await expect(startDockerPostgresWith({ ...real, env: { ...real.env, DOCKER_HOST: 'tcp://127.0.0.1:1' } })).rejects.toMatchObject({ code: 'FORBIDDEN_ENVIRONMENT' });
    await expect(startDockerPostgresWith({ ...real, platform: 'darwin' })).rejects.toMatchObject({ code: 'UNSUPPORTED_PLATFORM' });
    // The context of this machine against the other platform's only allowed context.
    const other = process.platform === 'win32' ? 'linux' : 'win32';
    await expect(startDockerPostgresWith({ ...real, platform: other })).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTEXT' });

    expect(snapshot()).toEqual(before);
  }, 60_000);
});
