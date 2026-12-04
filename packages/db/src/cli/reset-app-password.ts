/**
 * Sets the password of `lsc_app` to APP_DB_PASSWORD (ADR-018 D3; ADR-017). Only the password, and only of a role that
 * already meets the role policy: attributes and memberships are not touched and no migration is applied. Takes the
 * provisioning lock. Exit codes: see EXIT in ./args.ts.
 */
import { resetRolePassword } from '../provision.ts';
import { EXIT, exitCodeOf, failureLine, hintFor, parseResetArgs, RESET_USAGE, UsageError } from './args.ts';

async function main(): Promise<number> {
  try {
    parseResetArgs(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n${RESET_USAGE}`);
    return EXIT.USAGE;
  }

  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    console.error('DATABASE_ADMIN_URL must be set (see .env.example).');
    return EXIT.ERROR;
  }

  try {
    // Asked for only after the role was read and found to meet the policy; never printed.
    await resetRolePassword(adminUrl, { getPassword: () => process.env.APP_DB_PASSWORD, log: (message) => console.log(message) });
    console.log('lsc_app password set. Update DATABASE_URL to match and restart the API and the worker.');
    return EXIT.OK;
  } catch (err) {
    console.error(failureLine(err, 'password reset'));
    const hint = hintFor(err);
    if (hint) console.error(hint);
    return exitCodeOf(err);
  }
}

process.exitCode = await main();
