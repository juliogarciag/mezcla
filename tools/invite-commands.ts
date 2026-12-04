/**
 * What the owner's invite scripts say to the database (tools/invite.ts runs it through
 * `wrangler d1 execute`, which takes SQL as text and has no bound parameters). Invites are made
 * and revoked here only: the app itself never writes to the `invites` table.
 *
 * Every value that goes into the SQL is a number this module checked or text it quoted.
 */
import { hashInviteCode, makeInviteCode } from '../app/data/invite-code.ts';

const DEFAULT_DAILY_QUOTA = 20;
const MAX_LABEL_LENGTH = 80;

/** A new invite: the code to hand out, shown once, and the statement that stores its hash. */
export interface NewInvite {
  code: string;
  sql: string;
}

export interface NewInviteOptions {
  /** Who the invite is for. */
  label: string;
  /** Playlists a day. 20 when left out. */
  dailyQuota?: number;
  /** When the invite is created, in milliseconds. */
  createdAt: number;
}

export async function makeNewInvite(options: NewInviteOptions): Promise<NewInvite> {
  const label = readLabel(options.label);
  const dailyQuota = readWholeNumber(options.dailyQuota ?? DEFAULT_DAILY_QUOTA, 'The daily quota');
  const createdAt = readWholeNumber(options.createdAt, 'The creation time');
  const code = makeInviteCode();
  const codeHash = await hashInviteCode(code);
  const sql = `insert into invites (code_hash, label, daily_quota, created_at) values (${buildSqlText(codeHash)}, ${buildSqlText(label)}, ${dailyQuota}, ${createdAt}) returning id, label, daily_quota`;
  return { code, sql };
}

/** Every invite, newest first, with what it used on the current UTC day. */
export function buildListInvitesSql(): string {
  return `select invites.id, invites.label, invites.daily_quota, coalesce(invite_usage.playlist_count, 0) as used_today, strftime('%Y-%m-%d', invites.created_at / 1000, 'unixepoch') as created_day, strftime('%Y-%m-%d', invites.revoked_at / 1000, 'unixepoch') as revoked_day from invites left join invite_usage on invite_usage.invite_id = invites.id and invite_usage.usage_day = strftime('%Y-%m-%d', 'now') order by invites.id desc`;
}

/**
 * Revokes an invite. The statement returns the invite's row, or nothing when the id is unknown
 * or the invite was revoked before: its first `revoked_at` is kept.
 */
export function buildRevokeInviteSql(inviteId: number, revokedAt: number): string {
  const id = readWholeNumber(inviteId, 'The invite id');
  const time = readWholeNumber(revokedAt, 'The revocation time');
  return `update invites set revoked_at = ${time} where id = ${id} and revoked_at is null returning id, label`;
}

/** The link that redeems a code. The code is in the fragment, which a browser never sends. */
export function buildInviteLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/invite#${code}`;
}

function readLabel(value: string): string {
  const label = value.trim();
  // A control character has no place in a name, and a line break could hide what follows it.
  const hasControlCharacter = /\p{Cc}/u.test(label);
  const isLabel = label !== '' && label.length <= MAX_LABEL_LENGTH && !hasControlCharacter;
  if (!isLabel) {
    throw new Error(
      `A label says who the invite is for: 1 to ${MAX_LABEL_LENGTH} characters, on one line.`,
    );
  }
  return label;
}

function readWholeNumber(value: number, name: string): number {
  const isWholeNumber = Number.isSafeInteger(value) && value >= 0;
  if (!isWholeNumber) {
    throw new Error(`${name} must be a whole number, zero or more.`);
  }
  return value;
}

/** A SQL string literal: in SQLite the only character with a meaning inside one is the quote. */
function buildSqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
