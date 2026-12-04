/**
 * DKP-01..24: the refusals and checks of the Docker provider (ADR-018 D5.3 to D5.7, S7a), and the provider's own
 * sequence against a stand-in `docker` that records every command. No Docker, no server and no connection: the
 * stand-in makes every command fail or answer before the provider would open a TCP connection. The container, the
 * identity and the cleanup of real servers are tested in apps/api/test/docker-provider.harness.ts.
 */
import { describe, expect, it } from 'vitest';
import { DisposableRefused } from './disposable-policy.ts';
import {
  allowedContext,
  assertDatabaseName,
  containerProblems,
  DOCKER_IMAGE,
  DOCKER_IMAGE_DIGEST,
  DOCKER_LABEL_KEY,
  dockerIdentityProblems,
  hostPortOf,
  pgdataOf,
  refuseContext,
  refuseDockerEnvironment,
  refuseEngine,
  refuseImage,
  volumeProblems,
  type ContainerInspect,
  type ObservedDockerServer,
} from './docker-policy.ts';
import { DockerServerError, execIn, handleOf, removeRun, startDockerPostgresWith, type DockerCli, type DockerDeps } from './docker-provider.ts';

const NONCE = '0123456789abcdef';
const ID = 'a'.repeat(64);
const PGDATA = '/var/lib/postgresql/data';
const PASSWORD = 'stand-in-password-never-seen-in-args';

const goodInspect = (): ContainerInspect => ({
  Id: ID,
  Config: { Labels: { [DOCKER_LABEL_KEY]: NONCE } },
  HostConfig: { Tmpfs: { [PGDATA]: 'rw' }, Privileged: false, Binds: null },
  Mounts: [],
  NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '49153' }] } },
});

const goodObserved = (): ObservedDockerServer => ({
  serverVersionNum: '160016',
  dataDirectory: PGDATA,
  systemIdentifier: '7000000000000000001',
  inRecovery: false,
  databases: ['postgres', 'template0', 'template1'],
  appRoleExists: false,
});

async function failure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a failure');
}

describe('the policy', () => {
  it('DKP-01 each platform has one allowed context, and a platform without a provider has none', () => {
    expect(allowedContext('linux')).toBe('default');
    expect(allowedContext('win32')).toBe('desktop-linux');
    expect(allowedContext('darwin')).toBeUndefined();
    expect(allowedContext('freebsd')).toBeUndefined();
  });

  it('DKP-02 only the context of the platform is accepted; every other context, and every other platform, is refused', () => {
    expect(() => refuseContext('linux', 'default\n')).not.toThrow();
    expect(() => refuseContext('win32', 'desktop-linux')).not.toThrow();
    for (const [platform, context] of [['linux', 'desktop-linux'], ['win32', 'default'], ['win32', ''], ['win32', 'desktop-windows'], ['linux', 'colima'], ['linux', 'Default']] as const) {
      expect(() => refuseContext(platform, context), `${platform} ${context}`).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CONTEXT' }));
    }
    expect(() => refuseContext('darwin', 'desktop-linux')).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_PLATFORM' }));
  });

  it('DKP-03 the environment is refused by name, with no value, and a clean one passes', () => {
    for (const name of ['PGHOST', 'pgpassword', 'PGSSLMODE', 'TEST_DATABASE_ADMIN_URL', 'DOCKER_HOST', 'docker_context', 'LSC_EMBEDDED_PG_BIN_DIR']) {
      const env = { PATH: 'x', [name]: 'secret-value' };
      let thrown: unknown;
      try {
        refuseDockerEnvironment(env);
      } catch (err) {
        thrown = err;
      }
      expect(thrown, name).toBeInstanceOf(DisposableRefused);
      expect((thrown as DisposableRefused).code).toBe('FORBIDDEN_ENVIRONMENT');
      expect((thrown as Error).message).not.toContain('secret-value');
    }
    expect(() => refuseDockerEnvironment({ PATH: 'x', PGHOST: undefined })).not.toThrow();
    expect(() => refuseDockerEnvironment({ PATH: 'x', TEST_REDIS_URL: 'r' })).not.toThrow();
  });

  it('DKP-04 the engine must run Linux containers', () => {
    expect(() => refuseEngine('linux\n')).not.toThrow();
    for (const os of ['windows', '', 'Linux']) expect(() => refuseEngine(os), os).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_ENGINE' }));
  });

  it('DKP-05 the image must carry the pinned digest at the end of a RepoDigest', () => {
    expect(() => refuseImage([`postgres@${DOCKER_IMAGE_DIGEST}`])).not.toThrow();
    expect(() => refuseImage(['other@sha256:0000', `postgres@${DOCKER_IMAGE_DIGEST}`])).not.toThrow();
    for (const list of [[], ['postgres@sha256:0000'], ['postgres:16.16-alpine'], [`postgres@${DOCKER_IMAGE_DIGEST}00`], [DOCKER_IMAGE_DIGEST], [`postgres:${DOCKER_IMAGE_DIGEST}`]]) {
      expect(() => refuseImage(list), JSON.stringify(list)).toThrow(expect.objectContaining({ code: 'IMAGE_NOT_PINNED' }));
    }
  });

  it('DKP-06 PGDATA is the absolute path the image declares', () => {
    expect(pgdataOf(['PATH=/usr/bin', `PGDATA=${PGDATA}`])).toBe(PGDATA);
    for (const env of [[], ['PATH=/usr/bin'], ['PGDATA='], ['PGDATA=relative/dir']]) {
      expect(() => pgdataOf(env), JSON.stringify(env)).toThrow(expect.objectContaining({ code: 'NO_PGDATA' }));
    }
  });

  it('DKP-07 a database name is lsc_test_ and lower-case letters, digits and underscores', () => {
    for (const ok of ['lsc_test_a', 'lsc_test_1796296261866_ed1180', `lsc_test_${'x'.repeat(50)}`]) expect(() => assertDatabaseName(ok), ok).not.toThrow();
    for (const bad of ['role', 'postgres', 'lsc_test_', 'LSC_TEST_A', 'lsc_test_a;drop', 'lsc_test_"a"', `lsc_test_${'x'.repeat(51)}`, 'lsc_test_é']) {
      expect(() => assertDatabaseName(bad), bad).toThrow(expect.objectContaining({ code: 'INVALID_DATABASE_NAME' }));
    }
  });

  it('DKP-08 the container that was asked for has no problem, and each defect is named', () => {
    const expected = { id: ID, nonce: NONCE, pgdata: PGDATA };
    expect(containerProblems(goodInspect(), expected)).toEqual([]);
    const defects: [string, ContainerInspect, string][] = [
      ['id', { ...goodInspect(), Id: 'b'.repeat(64) }, 'id differs'],
      ['label', { ...goodInspect(), Config: { Labels: { [DOCKER_LABEL_KEY]: 'other' } } }, 'nonce differs'],
      ['no label', { ...goodInspect(), Config: { Labels: null } }, 'nonce differs'],
      ['mount', { ...goodInspect(), Mounts: [{ Type: 'volume' }] }, 'volume or bind mount'],
      ['binds', { ...goodInspect(), HostConfig: { ...goodInspect().HostConfig, Binds: ['/a:/b'] } }, 'binds'],
      ['no tmpfs', { ...goodInspect(), HostConfig: { Tmpfs: null, Privileged: false, Binds: null } }, 'not a tmpfs'],
      ['tmpfs elsewhere', { ...goodInspect(), HostConfig: { Tmpfs: { '/other': 'rw' }, Privileged: false, Binds: null } }, 'not a tmpfs'],
      ['privileged', { ...goodInspect(), HostConfig: { ...goodInspect().HostConfig, Privileged: true } }, 'privileged'],
      ['all interfaces', { ...goodInspect(), NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '49153' }] } } }, '127.0.0.1 alone'],
      ['two bindings', { ...goodInspect(), NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '1' }, { HostIp: '::1', HostPort: '2' }] } } }, '127.0.0.1 alone'],
      ['no binding', { ...goodInspect(), NetworkSettings: { Ports: { '5432/tcp': null } } }, 'no binding'],
      ['bad port', { ...goodInspect(), NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: 'x' }] } } }, 'no usable host port'],
    ];
    for (const [name, inspect, text] of defects) {
      expect(containerProblems(inspect, expected).join('; '), name).toContain(text);
    }
    // An empty inspection fails at least the id, the label, the tmpfs, the port and the usable host port.
    expect(containerProblems({}, expected).length).toBeGreaterThanOrEqual(5);
  });

  it('DKP-09 the host port is read only when there is exactly one valid binding', () => {
    expect(hostPortOf(goodInspect())).toBe(49153);
    expect(hostPortOf({})).toBeUndefined();
    expect(hostPortOf({ NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }] } } })).toBeUndefined();
    expect(hostPortOf({ NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '70000' }] } } })).toBeUndefined();
    expect(hostPortOf({ NetworkSettings: { Ports: { '5432/tcp': [{ HostPort: '1' }, { HostPort: '2' }] } } })).toBeUndefined();
  });

  it('DKP-10 the server identity: version, data directory, system identifier, recovery, databases and role', () => {
    const expected = { pgdata: PGDATA, systemIdentifier: '7000000000000000001' };
    expect(dockerIdentityProblems(goodObserved(), expected)).toEqual([]);
    const defects: [Partial<ObservedDockerServer>, string][] = [
      [{ serverVersionNum: '190000' }, 'server_version_num 190000'],
      [{ dataDirectory: '/elsewhere' }, 'is not PGDATA'],
      [{ systemIdentifier: '7000000000000000002' }, 'system identifier differs'],
      [{ systemIdentifier: '' }, 'system identifier differs'],
      [{ inRecovery: true }, 'in recovery'],
      [{ databases: ['postgres', 'template0', 'template1', 'extra'] }, 'databases'],
      [{ appRoleExists: true }, 'lsc_app already exists'],
    ];
    for (const [change, text] of defects) {
      expect(dockerIdentityProblems({ ...goodObserved(), ...change }, expected).join('; '), text).toContain(text);
    }
    expect(dockerIdentityProblems(goodObserved(), { pgdata: PGDATA, systemIdentifier: '' })).not.toEqual([]);
  });

  it('DKP-11 a volume that was added or removed since the baseline is named', () => {
    expect(volumeProblems(['a', 'b'], ['b', 'a'])).toEqual([]);
    expect(volumeProblems(['a'], ['a', 'c'])).toEqual(['volume added: c']);
    expect(volumeProblems(['a', 'b'], ['a'])).toEqual(['volume removed: b']);
  });
});

/** A stand-in for the docker CLI. Every command is recorded; the defaults describe a healthy engine and a healthy image. */
function standIn(overrides: Record<string, (args: readonly string[], env?: Readonly<Record<string, string>>) => string | Promise<string>> = {}) {
  const calls: string[][] = [];
  const envs: { args: string[]; env: Record<string, string> }[] = [];
  const state = { containers: [] as string[], volumes: ['v1'], pauses: 0 };
  const docker: DockerCli = async (args, env) => {
    calls.push([...args]);
    if (env) envs.push({ args: [...args], env: { ...env } });
    const override = overrides[args.slice(0, 2).join(' ')] ?? overrides[args[0] ?? ''];
    if (override) return override(args, env);
    const [a, b] = args;
    if (a === 'context') return 'desktop-linux\n';
    if (a === 'version') return 'linux\n';
    if (a === 'image' && b === 'inspect') return args.some((x) => x.includes('RepoDigests')) ? JSON.stringify([`postgres@${DOCKER_IMAGE_DIGEST}`]) : JSON.stringify(['PATH=/x', `PGDATA=${PGDATA}`]);
    if (a === 'volume') return `${state.volumes.join('\n')}\n`;
    if (a === 'run') {
      state.containers.push(ID);
      return `${ID}\n`;
    }
    if (a === 'inspect') return args.length > 2 ? `${NONCE}\n` : JSON.stringify([goodInspect()]);
    if (a === 'ps') return `${state.containers.join('\n')}\n`;
    if (a === 'rm') {
      state.containers = state.containers.filter((id) => id !== args[2]);
      return '';
    }
    if (a === 'logs') return 'server log line';
    if (a === 'exec') return '';
    throw new Error(`unexpected docker command: ${args.join(' ')}`);
  };
  const deps = (over: Partial<DockerDeps> = {}): DockerDeps => ({
    docker,
    platform: 'win32',
    env: { PATH: 'x' },
    nonce: () => NONCE,
    password: () => PASSWORD,
    pause: async () => {
      state.pauses++;
    },
    ...over,
  });
  const ran = (word: string) => calls.filter((c) => c[0] === word);
  return { calls, envs, state, docker, deps, ran };
}

describe('the sequence of the provider, with a stand-in docker', () => {
  it('DKP-12 a forbidden environment or a platform without a provider is refused before any container, image or volume command', async () => {
    const forbidden = standIn();
    expect(await failure(startDockerPostgresWith(forbidden.deps({ env: { PGHOST: 'x' } })))).toBeInstanceOf(DisposableRefused);
    expect(forbidden.calls).toEqual([]);

    const darwin = standIn();
    expect(await failure(startDockerPostgresWith(darwin.deps({ platform: 'darwin' })))).toMatchObject({ code: 'UNSUPPORTED_PLATFORM' });
    expect(darwin.calls).toEqual([['context', 'show']]);

    const wrongContext = standIn({ context: () => 'default\n' });
    expect(await failure(startDockerPostgresWith(wrongContext.deps()))).toMatchObject({ code: 'UNSUPPORTED_CONTEXT' });
    expect(wrongContext.calls).toEqual([['context', 'show']]);
  });

  it('DKP-13 an engine that does not run Linux containers is refused before the image is looked at', async () => {
    const windows = standIn({ version: () => 'windows\n' });
    expect(await failure(startDockerPostgresWith(windows.deps()))).toMatchObject({ code: 'UNSUPPORTED_ENGINE' });
    expect(windows.ran('image')).toEqual([]);
    expect(windows.ran('run')).toEqual([]);
  });

  it('DKP-14 an absent image is an error when pulling is not allowed, and nothing is pulled or run', async () => {
    const absent = standIn({
      'image inspect': () => {
        throw new DockerServerError('COMMAND_FAILED', 'No such image');
      },
    });
    const err = await failure(startDockerPostgresWith(absent.deps(), { allowPull: false }));
    expect(err).toMatchObject({ code: 'COMMAND_FAILED' });
    expect(err.message).toContain('pulling is not allowed');
    expect(absent.ran('pull')).toEqual([]);
    expect(absent.ran('run')).toEqual([]);
  });

  it('DKP-15 an image that does not carry the pinned digest is refused and no container is made', async () => {
    const other = standIn({ 'image inspect': () => JSON.stringify(['postgres@sha256:0000000000000000000000000000000000000000000000000000000000000000']) });
    expect(await failure(startDockerPostgresWith(other.deps()))).toMatchObject({ code: 'IMAGE_NOT_PINNED' });
    expect(other.ran('run')).toEqual([]);
    const none = standIn({ 'image inspect': () => 'null' });
    expect(await failure(startDockerPostgresWith(none.deps()))).toMatchObject({ code: 'IMAGE_NOT_PINNED' });
  });

  it('DKP-16 an absent image is pulled by its pinned reference when pulling is allowed, and only then', async () => {
    let present = false;
    const base = standIn({ run: () => Promise.reject(new DockerServerError('COMMAND_FAILED', 'stop here')) });
    const docker: DockerCli = async (args, env) => {
      if (args[0] === 'image' && !present) throw new DockerServerError('COMMAND_FAILED', 'No such image');
      if (args[0] === 'pull') {
        present = true;
        base.calls.push([...args]);
        return '';
      }
      return base.docker(args, env);
    };
    const err = await failure(startDockerPostgresWith(base.deps({ docker }), { allowPull: true }));
    expect(err.message).toContain('stop here');
    expect(base.ran('pull')).toEqual([['pull', DOCKER_IMAGE]]);
  });

  it('DKP-16b nothing is pulled by default: an absent image is an error unless the caller allows a pull', async () => {
    const absent = standIn({
      'image inspect': () => {
        throw new DockerServerError('COMMAND_FAILED', 'No such image');
      },
    });
    const err = await failure(startDockerPostgresWith(absent.deps()));
    expect(err.message).toContain('pulling is not allowed');
    expect(absent.ran('pull')).toEqual([]);
    expect(absent.ran('run')).toEqual([]);
  });

  it('DKP-17 a container is created only from the pinned image, with PGDATA on a tmpfs, a loopback port and a label, and the password only in the environment of that one command', async () => {
    const s = standIn({ inspect: (args) => (args.length > 2 ? `${NONCE}\n` : JSON.stringify([{ ...goodInspect(), Mounts: [{ Type: 'volume' }] }])) });
    await failure(startDockerPostgresWith(s.deps()));
    const [run] = s.ran('run');
    expect(run).toEqual([
      'run', '-d', '--rm', '--name', `lsc-disposable-${NONCE}`, '--label', `${DOCKER_LABEL_KEY}=${NONCE}`,
      '--tmpfs', `${PGDATA}:rw`, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_INITDB_ARGS=--locale=C -E UTF8', DOCKER_IMAGE,
    ]);
    expect(s.calls.flat().join(' ')).not.toContain(PASSWORD);
    expect(s.envs).toEqual([{ args: run, env: { POSTGRES_PASSWORD: PASSWORD } }]);
  });

  it('DKP-18 a command that printed no container id still leads to a removal by label, and the original error is kept', async () => {
    const s = standIn({ run: () => 'warning only\n' });
    const err = await failure(startDockerPostgresWith(s.deps()));
    expect(err).toMatchObject({ code: 'COMMAND_FAILED' });
    expect(err.message).toContain('no container id');
    const filter = ['ps', '-aq', '--no-trunc', '--filter', `label=${DOCKER_LABEL_KEY}=${NONCE}`];
    expect(s.ran('ps')).toEqual([filter, filter]);
    expect(s.ran('rm')).toEqual([]);
  });

  it('DKP-19 a container that fails the inspection is removed by id, after its label is read back, and the original error is kept', async () => {
    const s = standIn({ inspect: (args) => (args.length > 2 ? `${NONCE}\n` : JSON.stringify([{ ...goodInspect(), Mounts: [{ Type: 'bind' }] }])) });
    const err = await failure(startDockerPostgresWith(s.deps()));
    expect(err).toMatchObject({ code: 'IDENTITY_MISMATCH' });
    expect(err.message).toContain('volume or bind mount');
    expect(s.ran('rm')).toEqual([['rm', '-f', ID]]);
    expect(s.calls.findIndex((c) => c[0] === 'inspect' && c.length > 2)).toBeLessThan(s.calls.findIndex((c) => c[0] === 'rm'));
    expect(s.state.containers).toEqual([]);
  });

  it('DKP-20 a container that carries another label is not removed, and the cleanup fails', async () => {
    const s = standIn({ run: () => 'no id\n', ps: () => `${ID}\n`, inspect: () => 'someone-else\n' });
    const err = await failure(startDockerPostgresWith(s.deps()));
    expect(err).toMatchObject({ code: 'CLEANUP_FAILED' });
    expect(err.message).toContain('another label');
    expect(err.message).toContain('after: COMMAND_FAILED');
    expect(s.ran('rm')).toEqual([]);
  });

  it('DKP-21 a removal that fails is reported as CLEANUP_FAILED together with the error that led to it', async () => {
    const s = standIn({
      inspect: (args) => (args.length > 2 ? `${NONCE}\n` : JSON.stringify([{ ...goodInspect(), Mounts: [{ Type: 'volume' }] }])),
      rm: () => Promise.reject(new DockerServerError('COMMAND_FAILED', 'daemon refused')),
    });
    const err = await failure(startDockerPostgresWith(s.deps()));
    expect(err).toMatchObject({ code: 'CLEANUP_FAILED' });
    expect(err.message).toContain(ID);
    expect(err.message).toContain('daemon refused');
    expect(err.message).toContain('after: IDENTITY_MISMATCH');
  });

  it('DKP-22 a volume added during the run makes the cleanup fail even when no container is left', async () => {
    let listed = 0;
    const s = standIn({ run: () => 'no id\n', volume: () => (++listed === 1 ? 'v1\n' : 'v1\nv2\n') });
    const err = await failure(startDockerPostgresWith(s.deps()));
    expect(err).toMatchObject({ code: 'CLEANUP_FAILED' });
    expect(err.message).toContain('volume added: v2');
  });

  it('DKP-23 a server that never answers is reported as NOT_READY after 60 tries, with its log, and its container is removed', async () => {
    const s = standIn({ exec: () => Promise.reject(new DockerServerError('COMMAND_FAILED', 'not yet')) });
    const err = await failure(startDockerPostgresWith(s.deps()));
    expect(err).toMatchObject({ code: 'NOT_READY' });
    expect(err.message).toContain('server log line');
    expect(s.state.pauses).toBe(60);
    expect(s.ran('exec')).toHaveLength(60);
    expect(s.ran('rm')).toEqual([['rm', '-f', ID]]);
  });

  it('DKP-24 removeRun removes only what the label of its run returns, and succeeds only when nothing is left and the volumes are the baseline', async () => {
    const s = standIn();
    s.state.containers = [ID];
    await expect(removeRun(s.docker, NONCE, ['v1'])).resolves.toBeUndefined();
    expect(s.ran('rm')).toEqual([['rm', '-f', ID]]);
    expect(s.calls.flat()).not.toContain('prune');

    const kept = standIn({ rm: () => '' });
    kept.state.containers = [ID];
    await expect(removeRun(kept.docker, NONCE, ['v1'])).rejects.toMatchObject({ code: 'CLEANUP_FAILED' });

    const changed = standIn();
    await expect(removeRun(changed.docker, NONCE, ['v1', 'gone'])).rejects.toThrow('volume removed: gone');
  });
});

describe('a command in the container of a run (S7b)', () => {
  const SYSTEM_ID = '7000000000000000001';
  const handle = { containerId: ID, nonce: NONCE, systemIdentifier: SYSTEM_ID };

  /** The label and the system identifier that the stand-in container answers with; every other command is recorded. */
  function container(answers: { label?: string; systemId?: string } = {}) {
    const calls: string[][] = [];
    const docker: DockerCli = async (args) => {
      calls.push([...args]);
      if (args[0] === 'inspect') return `${answers.label ?? NONCE}\n`;
      if (args[0] === 'exec' && args.some((a) => a.includes('system_identifier'))) return `${answers.systemId ?? SYSTEM_ID}\n`;
      if (args[0] === 'exec') return 'done\n';
      throw new Error(`unexpected docker command: ${args.join(' ')}`);
    };
    return { calls, docker };
  }

  it('DKP-25 a command runs in the container only after its label and its system identifier were read back and match', async () => {
    const c = container();
    await expect(execIn(handle, ['pg_dump', '-U', 'postgres', 'db'], c.docker)).resolves.toBe('done\n');
    expect(c.calls).toHaveLength(3);
    expect(c.calls[0]).toEqual(['inspect', ID, '--format', `{{index .Config.Labels "${DOCKER_LABEL_KEY}"}}`]);
    expect(c.calls[1]?.slice(0, 3)).toEqual(['exec', ID, 'psql']);
    expect(c.calls[2]).toEqual(['exec', ID, 'pg_dump', '-U', 'postgres', 'db']);
  });

  it('DKP-26 a container that carries another label gets no command', async () => {
    const c = container({ label: 'another-run' });
    const err = await failure(execIn(handle, ['rm', '-f', '/tmp/x'], c.docker));
    expect(err).toMatchObject({ code: 'IDENTITY_MISMATCH' });
    expect(c.calls).toHaveLength(1);
    expect(c.calls.flat()).not.toContain('rm');
  });

  it('DKP-27 a server with another system identifier gets no command', async () => {
    const c = container({ systemId: '7000000000000000002' });
    const err = await failure(execIn(handle, ['dropdb', '-U', 'postgres', 'x'], c.docker));
    expect(err).toMatchObject({ code: 'IDENTITY_MISMATCH' });
    expect(c.calls.flat()).not.toContain('dropdb');
  });

  it('DKP-28 the handle is plain data of the identity: the id, the nonce and the system identifier, and nothing else', () => {
    const identity = { ...goodObserved(), systemIdentifier: SYSTEM_ID, containerId: ID, nonce: NONCE, image: DOCKER_IMAGE, hostPort: 49153 };
    expect(handleOf(identity)).toEqual({ containerId: ID, nonce: NONCE, systemIdentifier: SYSTEM_ID });
    expect(JSON.parse(JSON.stringify(handleOf(identity)))).toEqual(handleOf(identity));
  });
});
