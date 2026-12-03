/**
 * The SCRAM-SHA-256 verifier of a role password, built on this side of the connection (ADR-018 D3, Proposed; S4.3).
 *
 * `CREATE ROLE ... PASSWORD` and `ALTER ROLE ... PASSWORD` are utility statements: they take no `$1`, so a plaintext
 * password would have to be written into the SQL text, where a server that logs DDL, or the statement of an error, can
 * keep it. PostgreSQL stores a string that is already a SCRAM verifier as it is, whatever `password_encryption` says,
 * so what is sent is the verifier and never the password.
 *
 * A verifier is still sensitive: a stolen one allows an offline guess of the password. Nothing in this module prints
 * one, and no message of an error it throws carries a password, a salt or a verifier.
 *
 * Pure apart from the random salt and the key derivation. It reads no environment and connects to nothing.
 */
import { createHash, createHmac, pbkdf2, randomBytes } from 'node:crypto';

/**
 * The most iterations that this project builds a verifier for. node-postgres (pg >= 8.21.0) refuses a server that asks
 * for more than 100,000 iterations unless `scramMaxIterations` is raised, which this project does not do: a role whose
 * verifier needs more could not be logged in to by the API or the worker. Not the limit of PostgreSQL, and not lowered
 * to PostgreSQL's default of 4096 either: the iteration count of a verifier has to be the one the server is configured
 * with (see iterationsOfSetting).
 */
export const MAX_SUPPORTED_SCRAM_ITERATIONS = 100_000;

/** The shortest password this project accepts. Length is not entropy: an operational password has to be random. */
export const MIN_PASSWORD_LENGTH = 12;

/** The salt of a verifier, in bytes (at least 16; PostgreSQL itself uses 16). */
export const SCRAM_SALT_BYTES = 16;

/** A refusal of a password or of a server setting, before anything is built. The message names the rule, never a value of the data. */
export class ScramRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScramRefused';
  }
}

/**
 * Printable ASCII, 0x21 to 0x7E, no space, at least 12 characters. In that range SASLprep (which PostgreSQL and
 * node-postgres both apply) changes nothing, so the key derived here is the key either of them derives at login.
 */
export function checkPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || !/^[\x21-\x7e]+$/.test(password)) {
    throw new ScramRefused(`the password must be at least ${MIN_PASSWORD_LENGTH} characters, all of them printable ASCII from "!" to "~" (no space)`);
  }
}

/** What `pg_settings` says about `scram_iterations`: the three columns, as read. */
export interface ScramSettingRow {
  readonly setting: unknown;
  readonly source: unknown;
  readonly context: unknown;
}

/**
 * The sources that are the configuration of the server itself. `ALTER SYSTEM` writes postgresql.auto.conf, which is
 * the configuration file. Everything else (`global`, `database`, `user`, `database user`, `client`, `session`,
 * `override`, an environment variable, `interactive`, `test`, or a source not known here) is a setting of this
 * connection or of some of the roles and databases, and a verifier built on it would not be the one the server is
 * configured for: an unauthenticated client could tell from the logins which roles exist (PostgreSQL 16 documentation
 * of `scram_iterations`).
 */
const SERVER_SOURCES: ReadonlySet<string> = new Set(['default', 'configuration file', 'command line']);

/**
 * The number of iterations to build a verifier with: the one of the server, read from this very connection, or a
 * refusal. Never invented and never lowered. The text of a refusal carries the source, the context and the number
 * (they are the server's own, short and not secret), and it is bounded.
 */
export function iterationsOfSetting(row: unknown): number {
  const fields = typeof row === 'object' && row !== null ? (row as Record<string, unknown>) : {};
  const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 40) : '(not text)');
  if (typeof fields['setting'] !== 'string' || !/^[1-9][0-9]{0,9}$/.test(fields['setting'])) {
    throw new ScramRefused('scram_iterations could not be read as a positive whole number from the server');
  }
  if (typeof fields['source'] !== 'string' || !SERVER_SOURCES.has(fields['source'])) {
    throw new ScramRefused(
      `scram_iterations is set by "${text(fields['source'])}" (context "${text(fields['context'])}"), not by the configuration of the server ` +
        '(default, configuration file or command line); a verifier built on it would not match the other logins',
    );
  }
  const iterations = Number(fields['setting']);
  if (iterations > MAX_SUPPORTED_SCRAM_ITERATIONS) {
    throw new ScramRefused(
      `the server asks for ${iterations} SCRAM iterations; this project supports at most ${MAX_SUPPORTED_SCRAM_ITERATIONS}, ` +
        'the limit of node-postgres, above which the application could not log in. Nothing was lowered or raised',
    );
  }
  return iterations;
}

const derive = (password: string, salt: Buffer, iterations: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    // Asynchronous, so that the command does not stop the event loop; the cost is bounded by MAX_SUPPORTED_SCRAM_ITERATIONS.
    pbkdf2(password, salt, iterations, 32, 'sha256', (error, key) => (error ? reject(new ScramRefused('the key could not be derived')) : resolve(key)));
  });

const hmac = (key: Buffer, message: string) => createHmac('sha256', key).update(message, 'utf8').digest();

/**
 * `SCRAM-SHA-256$<iterations>:<base64 salt>$<base64 StoredKey>:<base64 ServerKey>`, with
 * SaltedPassword = PBKDF2-HMAC-SHA256(password, salt, iterations, 32), ClientKey = HMAC(SaltedPassword, "Client Key"),
 * StoredKey = SHA256(ClientKey) and ServerKey = HMAC(SaltedPassword, "Server Key").
 *
 * `salt` is for a test only; it is random (16 bytes) otherwise.
 */
export async function scramVerifier(password: unknown, iterations: number, salt: Buffer = randomBytes(SCRAM_SALT_BYTES)): Promise<string> {
  checkPassword(password);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_SUPPORTED_SCRAM_ITERATIONS) {
    throw new ScramRefused(`the number of iterations must be a whole number from 1 to ${MAX_SUPPORTED_SCRAM_ITERATIONS}`);
  }
  if (salt.length < SCRAM_SALT_BYTES) throw new ScramRefused(`the salt must be at least ${SCRAM_SALT_BYTES} bytes`);
  const salted = await derive(password, salt, iterations);
  const storedKey = createHash('sha256').update(hmac(salted, 'Client Key')).digest();
  const serverKey = hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/** Whether a string has the shape of a verifier. For a test that looks for one in an output; it says nothing of the data. */
export const VERIFIER_PATTERN = /SCRAM-SHA-256\$[0-9]+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+/;
