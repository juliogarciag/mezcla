/**
 * The owner's invite scripts (AGENTS.md, "Commands"):
 *
 *   pnpm invite:create <label> [--quota <n>] [--origin <url>] [--remote]
 *   pnpm invite:list [--remote]
 *   pnpm invite:revoke <id> [--remote]
 *
 * They run SQL on the D1 database through `wrangler d1 execute`: the local one under .wrangler/
 * (`--local`, the default) or the production one (`--remote`). Node runs this file as it is.
 */
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import {
  buildInviteLink,
  buildListInvitesSql,
  buildRevokeInviteSql,
  makeNewInvite,
} from './invite-commands.ts';

const USAGE = `Usage:
  pnpm invite:create <label> [--quota <n>] [--origin <url>] [--remote]
  pnpm invite:list [--remote]
  pnpm invite:revoke <id> [--remote]`;

interface Arguments {
  command: string | undefined;
  /** What follows the command: the label, or the id. */
  operand: string | undefined;
  isRemote: boolean;
  quota: string | undefined;
  origin: string | undefined;
}

type Row = Record<string, unknown>;

try {
  await runCommand(readArguments());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

async function runCommand(commandLine: Arguments): Promise<void> {
  if (commandLine.command === 'create') {
    return runCreate(commandLine);
  }
  if (commandLine.command === 'list') {
    return runList(commandLine);
  }
  if (commandLine.command === 'revoke') {
    return runRevoke(commandLine);
  }
  throw new Error(USAGE);
}

async function runCreate(commandLine: Arguments): Promise<void> {
  if (commandLine.operand === undefined) {
    throw new Error(USAGE);
  }
  const invite = await makeNewInvite({
    label: commandLine.operand,
    dailyQuota: readQuota(commandLine.quota),
    createdAt: Date.now(),
  });
  const row = findCreatedInvite(invite.sql, commandLine.isRemote);
  console.log(`Invite ${row.id} for "${row.label}", ${row.daily_quota} playlists a day.`);
  console.log('The code is shown this once and is not stored. Send this link:');
  console.log(`  ${buildInviteLink(readOrigin(commandLine), invite.code)}`);
  console.log(`Or the code alone, to paste on the /invite page: ${invite.code}`);
  const isOriginUnknown = commandLine.isRemote && commandLine.origin === undefined;
  if (isOriginUnknown) {
    console.log('Pass --origin <url> to print the link with the address Mezcla is deployed at.');
  }
}

function runList(commandLine: Arguments): void {
  const rows = runSql(buildListInvitesSql(), commandLine.isRemote);
  if (rows.length === 0) {
    console.log('There are no invites.');
    return;
  }
  console.table(
    rows.map((row) => ({
      id: row.id,
      label: row.label,
      'used today': `${row.used_today} of ${row.daily_quota}`,
      created: row.created_day,
      revoked: row.revoked_day ?? '',
    })),
  );
}

function runRevoke(commandLine: Arguments): void {
  const operand = commandLine.operand ?? '';
  if (!/^\d+$/.test(operand)) {
    throw new Error(USAGE);
  }
  const row = runSql(buildRevokeInviteSql(Number(operand), Date.now()), commandLine.isRemote)[0];
  if (row === undefined) {
    throw new Error(`No invite ${operand} to revoke: the id is unknown or already revoked.`);
  }
  console.log(
    `Revoked invite ${row.id} for "${row.label}". It gives no access from the next request.`,
  );
}

/** `--quota` as a count of one or more, or undefined when it was not passed. */
function readQuota(quota: string | undefined): number | undefined {
  if (quota === undefined) {
    return undefined;
  }
  // Number('') is 0 and Number('0x10') is 16: only digits are a count.
  const isCount = /^\d+$/.test(quota) && Number(quota) >= 1;
  if (!isCount) {
    throw new Error('--quota takes a whole number of playlists a day, 1 or more.');
  }
  return Number(quota);
}

/**
 * Runs the statement that stores a new invite and returns its row. When the answer cannot be
 * read, the invite may exist all the same, with a code nobody was shown: the error says so.
 */
function findCreatedInvite(sql: string, isRemote: boolean): Row {
  let row: Row | undefined;
  try {
    row = runSql(sql, isRemote)[0];
  } catch (error) {
    throw new Error(
      'The database gave no answer that could be read. The invite may exist with a code nobody saw: look for it with `pnpm invite:list` and revoke it.',
      { cause: error },
    );
  }
  if (row === undefined) {
    throw new Error('The database stored no invite.');
  }
  return row;
}

/** Where the app is, for the link: `--origin`, or the local dev server for a local invite. */
function readOrigin(commandLine: Arguments): string {
  if (commandLine.origin !== undefined) {
    return commandLine.origin;
  }
  if (commandLine.isRemote) {
    return 'https://<where mezcla is deployed>';
  }
  return `http://localhost:${process.env.PORT ?? '5200'}`;
}

function readArguments(): Arguments {
  const parsed = parseArgs({
    allowPositionals: true,
    options: {
      local: { type: 'boolean' },
      remote: { type: 'boolean' },
      quota: { type: 'string' },
      origin: { type: 'string' },
    },
  });
  const isRemote = parsed.values.remote === true;
  const isBoth = isRemote && parsed.values.local === true;
  if (isBoth) {
    throw new Error('Pass --local or --remote, not both.');
  }
  if (parsed.positionals.length > 2) {
    throw new Error(`Put a label of several words in quotes.\n${USAGE}`);
  }
  return {
    command: parsed.positionals[0],
    operand: parsed.positionals[1],
    isRemote,
    quota: parsed.values.quota,
    origin: parsed.values.origin,
  };
}

/** The rows one statement returns from the local or the production database. */
function runSql(sql: string, isRemote: boolean): Row[] {
  // Wrangler's output is read here, not shown, so a question it asked about the production
  // database would wait unseen. `--remote` was the owner's answer.
  const target = isRemote ? ['--remote', '--yes'] : ['--local'];
  const output = execFileSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'mezcla', ...target, '--json', `--command=${sql}`],
    { cwd: import.meta.dirname, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
  );
  const results = JSON.parse(output) as { results: Row[] }[];
  return results[0]?.results ?? [];
}
