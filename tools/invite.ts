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

try {
  await runCommand(readArguments());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

async function runCommand(command: Arguments): Promise<void> {
  if (command.command === 'create') {
    return runCreate(command);
  }
  if (command.command === 'list') {
    return runList(command);
  }
  if (command.command === 'revoke') {
    return runRevoke(command);
  }
  throw new Error(USAGE);
}

async function runCreate(command: Arguments): Promise<void> {
  if (command.operand === undefined) {
    throw new Error(USAGE);
  }
  const invite = await makeNewInvite({
    label: command.operand,
    dailyQuota: command.quota === undefined ? undefined : Number(command.quota),
    createdAt: Date.now(),
  });
  const row = runSql(invite.sql, command.isRemote)[0];
  console.log(`Invite ${row?.id} for "${row?.label}", ${row?.daily_quota} playlists a day.`);
  console.log('The code is shown this once and is not stored. Send this link:');
  console.log(`  ${buildInviteLink(readOrigin(command), invite.code)}`);
  console.log(`Or the code alone, to paste on the /invite page: ${invite.code}`);
}

function runList(command: Arguments): void {
  const rows = runSql(buildListInvitesSql(), command.isRemote);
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

function runRevoke(command: Arguments): void {
  const isId = command.operand !== undefined && /^\d+$/.test(command.operand);
  if (!isId) {
    throw new Error(USAGE);
  }
  const rows = runSql(buildRevokeInviteSql(Number(command.operand), Date.now()), command.isRemote);
  const row = rows[0];
  if (row === undefined) {
    throw new Error(
      `No invite ${command.operand} to revoke: the id is unknown or already revoked.`,
    );
  }
  console.log(
    `Revoked invite ${row.id} for "${row.label}". It gives no access from the next request.`,
  );
}

/** Where the app is, for the link: `--origin`, or the local dev server for a local invite. */
function readOrigin(command: Arguments): string {
  if (command.origin !== undefined) {
    return command.origin;
  }
  if (command.isRemote) {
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
function runSql(sql: string, isRemote: boolean): Record<string, unknown>[] {
  const output = execFileSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'd1',
      'execute',
      'mezcla',
      isRemote ? '--remote' : '--local',
      '--json',
      `--command=${sql}`,
    ],
    { cwd: import.meta.dirname, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
  );
  const results = JSON.parse(output) as { results: Record<string, unknown>[] }[];
  return results[0]?.results ?? [];
}
