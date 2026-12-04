/**
 * What must hold before, and while, a disposable PostgreSQL runs in a Docker container (ADR-018 D5.3 to D5.7,
 * Proposed; step S7a of its Phase 1). Refusals and checks only: this module starts nothing, connects to nothing and
 * runs no program. The caller passes in what it read.
 *
 * Three deliberate differences from the text of ADR-018, all recorded for the founder (2026-12-03):
 *  - D5.7 refuses "a non-default Docker context". Docker Desktop on Windows uses the context `desktop-linux`, so the
 *    text would refuse the only machine this is developed on. The exact name `desktop-linux` is accepted on win32,
 *    and only there; on linux only `default` is accepted; anything else, and every other platform, is refused.
 *  - D5.7 says the image is "pulled by digest". Here the image is checked by the digest it carries, wherever it
 *    came from; the provider pulls it only when it is absent and the caller allows it.
 *  - D9.1 names the image "postgres:16.16-alpine@sha256:...". Here the reference is "postgres@sha256:..." (see
 *    DOCKER_IMAGE): the same digest, without a tag that the local engine may not know.
 *
 * Not a security boundary: whoever can edit this file can edit the pinned digest, and a person with access to the
 * Docker engine can do anything to it.
 */
import { refuseEnvironment } from './disposable-policy.ts';

/**
 * The probed image (ADR-018 D9.1, docker-probe.yml; "postgres:16.16-alpine" there). A pull failure is a failure:
 * there is no floating tag. The reference is the digest alone: Docker ignores the tag of a "name:tag@digest"
 * reference when it pulls, and the engine of the machine this was developed on (containerd image store) does not
 * resolve such a reference to an image that it holds under another tag, while it does resolve "name@digest".
 * The digest is what pins the content; refuseImage() checks it again on the image that is found.
 */
export const DOCKER_IMAGE_DIGEST = 'sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d';
export const DOCKER_IMAGE = `postgres@${DOCKER_IMAGE_DIGEST}`;
export const DOCKER_SERVER_VERSION_NUM = '160016';
/** The label that marks a container of one run; its value is the nonce of that run. */
export const DOCKER_LABEL_KEY = 'lsc.disposable';
export const CONTAINER_PORT = 5432;

export type DockerRefusalCode =
  | 'FORBIDDEN_ENVIRONMENT'
  | 'UNSUPPORTED_PLATFORM'
  | 'UNSUPPORTED_CONTEXT'
  | 'UNSUPPORTED_ENGINE'
  | 'IMAGE_NOT_PINNED'
  | 'NO_PGDATA'
  | 'INVALID_DATABASE_NAME';

export class DockerRefused extends Error {
  readonly code: DockerRefusalCode;
  constructor(code: DockerRefusalCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'DockerRefused';
    this.code = code;
  }
}

/** PG*, TEST_DATABASE_ADMIN_URL, LSC_EMBEDDED_PG_BIN_DIR, DOCKER_HOST and DOCKER_CONTEXT, by name only. Throws DisposableRefused. */
export const refuseDockerEnvironment = refuseEnvironment;

/** The one context each platform may use; undefined for a platform with no Docker provider. */
export function allowedContext(platform: string): string | undefined {
  if (platform === 'linux') return 'default';
  if (platform === 'win32') return 'desktop-linux';
  return undefined;
}

export function refuseContext(platform: string, context: string): void {
  const allowed = allowedContext(platform);
  if (allowed === undefined) {
    throw new DockerRefused('UNSUPPORTED_PLATFORM', `no Docker provider for "${platform}"; there is no fallback`);
  }
  if (context.trim() !== allowed) {
    throw new DockerRefused('UNSUPPORTED_CONTEXT', `the Docker context is "${context.trim()}", this platform accepts only "${allowed}"`);
  }
}

/** The engine must run Linux containers: the image is a Linux image. */
export function refuseEngine(serverOs: string): void {
  if (serverOs.trim() !== 'linux') {
    throw new DockerRefused('UNSUPPORTED_ENGINE', `the Docker engine reports "${serverOs.trim()}", not "linux"`);
  }
}

/** RepoDigests of the local image: one of them must carry the pinned digest. */
export function refuseImage(repoDigests: readonly string[]): void {
  if (!repoDigests.some((entry) => entry.endsWith(`@${DOCKER_IMAGE_DIGEST}`))) {
    throw new DockerRefused('IMAGE_NOT_PINNED', `no RepoDigest of the image ends with @${DOCKER_IMAGE_DIGEST} (${repoDigests.length} listed)`);
  }
}

/** The PGDATA the image declares, from its `Config.Env`. */
export function pgdataOf(env: readonly string[]): string {
  const entry = env.find((line) => line.startsWith('PGDATA='));
  const value = entry?.slice('PGDATA='.length);
  if (!value || !value.startsWith('/')) throw new DockerRefused('NO_PGDATA', 'the image declares no absolute PGDATA');
  return value;
}

const DATABASE_NAME = /^lsc_test_[a-z0-9_]{1,50}$/;

export function assertDatabaseName(name: string): void {
  if (!DATABASE_NAME.test(name)) throw new DockerRefused('INVALID_DATABASE_NAME', `${JSON.stringify(name)} is not lsc_test_*`);
}

/** The part of `docker inspect` of a container that the checks read. Anything missing counts as a problem. */
export interface ContainerInspect {
  readonly Id?: string;
  readonly Config?: { readonly Labels?: Readonly<Record<string, string>> | null };
  readonly HostConfig?: {
    readonly Tmpfs?: Readonly<Record<string, string>> | null;
    readonly Privileged?: boolean;
    readonly Binds?: readonly string[] | null;
  };
  readonly Mounts?: readonly unknown[] | null;
  readonly NetworkSettings?: {
    readonly Ports?: Readonly<Record<string, readonly { readonly HostIp?: string; readonly HostPort?: string }[] | null>> | null;
  };
}

export interface ExpectedContainer {
  readonly id: string;
  readonly nonce: string;
  readonly pgdata: string;
}

function bindings(inspect: ContainerInspect): readonly { readonly HostIp?: string; readonly HostPort?: string }[] {
  return inspect.NetworkSettings?.Ports?.[`${CONTAINER_PORT}/tcp`] ?? [];
}

/** The host port that Docker chose, when there is exactly one binding. */
export function hostPortOf(inspect: ContainerInspect): number | undefined {
  const list = bindings(inspect);
  if (list.length !== 1) return undefined;
  const port = Number(list[0]?.HostPort);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
}

/** What is wrong with the container, as short texts; empty when it is the container that was asked for. */
export function containerProblems(inspect: ContainerInspect, expected: ExpectedContainer): string[] {
  const list = bindings(inspect);
  const checks: [boolean, string][] = [
    [inspect.Id === expected.id, 'the id differs from the one the create command printed'],
    [inspect.Config?.Labels?.[DOCKER_LABEL_KEY] === expected.nonce, 'the label nonce differs'],
    [(inspect.Mounts ?? []).length === 0, 'the container has a volume or bind mount'],
    [(inspect.HostConfig?.Binds ?? []).length === 0, 'the container has binds'],
    [inspect.HostConfig?.Tmpfs?.[expected.pgdata] !== undefined, 'PGDATA is not a tmpfs'],
    [inspect.HostConfig?.Privileged !== true, 'the container is privileged'],
    [list.length === 1 && list[0]?.HostIp === '127.0.0.1', `the port is not bound to 127.0.0.1 alone (${list.map((b) => b.HostIp).join(', ') || 'no binding'})`],
    [hostPortOf(inspect) !== undefined, 'no usable host port'],
  ];
  return checks.filter(([ok]) => !ok).map(([, problem]) => problem);
}

/** What the server says about itself over TCP from the host. */
export interface ObservedDockerServer {
  readonly serverVersionNum: string;
  readonly dataDirectory: string;
  readonly systemIdentifier: string;
  readonly inRecovery: boolean;
  readonly databases: readonly string[];
  readonly appRoleExists: boolean;
}

export interface ExpectedDockerServer {
  readonly pgdata: string;
  /** Read inside the container, by psql on the socket, before the host connects. */
  readonly systemIdentifier: string;
}

export function dockerIdentityProblems(observed: ObservedDockerServer, expected: ExpectedDockerServer): string[] {
  const checks: [boolean, string][] = [
    [observed.serverVersionNum === DOCKER_SERVER_VERSION_NUM, `server_version_num ${observed.serverVersionNum}`],
    [observed.dataDirectory === expected.pgdata, `data_directory ${observed.dataDirectory} is not PGDATA`],
    [observed.systemIdentifier !== '' && observed.systemIdentifier === expected.systemIdentifier, 'the system identifier differs from the one read inside the container'],
    [!observed.inRecovery, 'the server is in recovery'],
    [observed.databases.join() === 'postgres,template0,template1', `databases ${observed.databases.join(', ')}`],
    [!observed.appRoleExists, 'role lsc_app already exists'],
  ];
  return checks.filter(([ok]) => !ok).map(([, problem]) => problem);
}

/** Volumes added or removed since the baseline; both lists are volume names. Empty when nothing changed. */
export function volumeProblems(before: readonly string[], after: readonly string[]): string[] {
  const b = new Set(before);
  const a = new Set(after);
  return [
    ...after.filter((name) => !b.has(name)).map((name) => `volume added: ${name}`),
    ...before.filter((name) => !a.has(name)).map((name) => `volume removed: ${name}`),
  ];
}
