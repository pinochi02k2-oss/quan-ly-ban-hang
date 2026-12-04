/**
 * Creates the application role `lsc_app`, restates its attributes, or finds it as the policy requires (ADR-018 D3).
 * The only command that creates the role. Needs a superuser DATABASE_ADMIN_URL; APP_DB_PASSWORD only if the role has to
 * be created. Never changes the password of a role that exists (db:reset-app-password does) and never removes a
 * membership. Exit codes: see EXIT in ./args.ts.
 */
import { provisionRole } from '../provision.ts';
import { EXIT, exitCodeOf, failureLine, hintFor, parseProvisionArgs, PROVISION_USAGE, REPAIR_FLAG, UsageError, type ProvisionArgs } from './args.ts';

async function main(): Promise<number> {
  let args: ProvisionArgs;
  try {
    args = parseProvisionArgs(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n${PROVISION_USAGE}`);
    return EXIT.USAGE;
  }

  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    console.error('DATABASE_ADMIN_URL must be set (see .env.example).');
    return EXIT.ERROR;
  }

  try {
    // The password is read from the environment only when the role has to be created, and is never printed.
    const outcome = await provisionRole(adminUrl, { repairAttributes: args.repairAttributes, getPassword: () => process.env.APP_DB_PASSWORD, log: (message) => console.log(message) });
    if (outcome === 'created') console.log('lsc_app was created. Set DATABASE_URL to log in as lsc_app with the password of APP_DB_PASSWORD.');
    else if (outcome === 'repaired') console.log('The attributes of lsc_app were restated. Its password and memberships were not touched.');
    else console.log(`lsc_app already meets the role policy. Nothing was changed${args.repairAttributes ? ` (${REPAIR_FLAG} had nothing to repair)` : ''}.`);
    return EXIT.OK;
  } catch (err) {
    // Only the message: an error object can carry the connection string, password included.
    console.error(failureLine(err, 'provisioning'));
    const hint = hintFor(err);
    if (hint) console.error(hint);
    return exitCodeOf(err);
  }
}

process.exitCode = await main();
