// Runtime validation of everything that crosses a trust boundary. The public
// invoice and service schemas come from @deadhop/client; the operator
// management schemas below exist only in the dashboard. Objects are strict, so
// a response with unexpected fields is rejected rather than rendered.
import { z } from 'zod';
import {
  InfoSchema,
  InvoiceSchema,
  StatusSchema,
  hexKey,
  invoiceWith,
  normalizePubkey,
  sats,
  text,
  unixTime,
  type Invoice,
  type InvoiceStatus,
  type ServiceConfig,
  type ServiceInfo,
} from '@deadhop/client/schemas';

export { InfoSchema, InvoiceSchema, StatusSchema, normalizePubkey };
export type { Invoice };
export type Status = InvoiceStatus;
export type Info = ServiceInfo;

/**
 * Where the dashboard reaches the service. `serverPubkey` is the public
 * invoices key (the one customers use); operators sign in through the
 * separate `adminPubkey`, on `adminRelays` when that key uses other relays
 * than the public one.
 */
export type Config = ServiceConfig & { adminPubkey: string; adminRelays?: string[]; platform?: 'umbrel' | 'startos' };

const keyField = (name: string) =>
  z.string().transform((v, ctx) => {
    const hex = normalizePubkey(v);
    if (hex === null) {
      ctx.addIssue({ code: 'custom', message: `${name} must be a hex key or npub` });
      return z.NEVER;
    }
    return hex;
  });
const relayList = z.array(z.string().regex(/^wss?:\/\/[^\s]+$/)).min(1).max(8);

export const ConfigSchema = z.strictObject({
  serverPubkey: keyField('serverPubkey'),
  adminPubkey: keyField('adminPubkey'),
  relays: relayList,
  adminRelays: relayList.optional(),
  /** Set when a node platform (Umbrel, StartOS) runs the service as a packaged app. */
  platform: z.enum(['umbrel', 'startos']).optional(),
});

/** An invoice with what only operators see. */
export type AdminInvoice = Invoice & {
  index: number;
  creator: string;
  /** The invoice key it came in on; only when asked for (`with_key`). */
  key?: string;
};
export const AdminInvoiceSchema = invoiceWith({
  index: z.number().int().min(0),
  creator: hexKey,
  key: z.string().min(1).max(40).optional(),
}) as unknown as z.ZodType<AdminInvoice>;

export const InvoiceListSchema = z.strictObject({
  invoices: z.array(AdminInvoiceSchema).max(200),
  next_before: z.number().int().min(0).nullable(),
});
export type InvoiceList = z.infer<typeof InvoiceListSchema>;

export const StatsSchema = z.strictObject({
  pending: z.number().int().min(0),
  detected: z.number().int().min(0),
  confirmed: z.number().int().min(0),
  expired: z.number().int().min(0),
  confirmed_sat: z.number().int().min(0),
  detected_sat: z.number().int().min(0),
  next_index: z.number().int().min(0),
  tip_height: z.number().int().min(0).nullable(),
  last_poll_at: unixTime.nullable(),
  chain_ok: z.boolean(),
  watch_errors: z.number().int().min(0),
});
export type Stats = z.infer<typeof StatsSchema>;

// ---- Operator management --------------------------------------------------

// The network part (relays, proxies, rules, relay health, the privacy
// audit) lives with the network views; it is part of this API too.
export * from '@deadhop/network-ui/schemas';
import {
  KeyInfoSchema,
  ProxyCheckSchema,
  ProxyPoolSchema,
  ProxySettingsSchema,
  RelayHealthSchema,
  RelayStateSchema,
  count,
  keyIds,
  shortText,
} from '@deadhop/network-ui/schemas';

/** The node platform whose package runs the service (umbrelOS, StartOS), as the service reports it. */
export const PlatformSchema = z.strictObject({
  id: z.enum(['umbrel', 'startos']),
  name: z.string().max(40),
  machine: z.string().max(20),
  settings_place: z.string().max(200),
  indexer_place: z.string().max(200).nullable(),
  electrum_on_device: z.string().max(40).nullable(),
  tor_proxy: z.string().max(300).nullable(),
  use_tor: z.boolean(),
});
export type PlatformView = z.infer<typeof PlatformSchema>;

export const HealthSchema = z.strictObject({
  service: z.strictObject({
    version: z.string().max(40),
    started_at: unixTime,
    uptime_secs: count,
    online_since: unixTime,
    paused: z.boolean(),
    restarts: count,
    restart_pending: z.boolean(),
  }),
  keys: z.array(KeyInfoSchema).max(8),
  relays: z.array(RelayStateSchema).max(8),
  proxy: z.string().max(300),
  proxy_check: ProxyCheckSchema.nullable(),
  proxy_pool: ProxyPoolSchema,
  relay_health: z.array(RelayHealthSchema).max(8),
  chain: z.strictObject({
    ok: z.boolean(),
    tip_height: count.nullable(),
    last_poll_at: unixTime.nullable(),
    poll_secs: count,
    watch_errors: count,
    backend_local: z.boolean(),
    transport: z.enum(['tcp', 'tls', 'tls-pinned']),
  }),
  database: z.strictObject({
    ok: z.boolean(),
    size_bytes: count,
    invoices: count,
    backups: count,
    last_backup_at: unixTime.nullable(),
  }),
  warnings: z.array(shortText).max(20),
  platform: PlatformSchema.optional(),
});
export type Health = z.infer<typeof HealthSchema>;

export const SweepModeSchema = z.enum(['payjoin', 'coinjoin']);
export type SweepMode = z.infer<typeof SweepModeSchema>;

export const MetricsSchema = z.strictObject({
  now: unixTime,
  online_since: unixTime,
  addresses_created: count,
  invoices: count,
  payments: count,
  received_sat: sats,
  windows: z
    .array(
      z.strictObject({
        label: z.enum(['24h', '7d', '30d', '365d']),
        secs: count,
        available: z.boolean(),
        count,
        sat: sats,
      }),
    )
    .max(4),
  sweep: z.strictObject({
    enabled: z.boolean(),
    mode: SweepModeSchema,
    threshold_sat: sats,
    received_sat: sats,
    due: z.boolean(),
  }),
});
export type Metrics = z.infer<typeof MetricsSchema>;

export const RangeSchema = z.enum(['day', 'week', 'month', 'year']);
export type Range = z.infer<typeof RangeSchema>;

export const SeriesSchema = z.strictObject({
  range: RangeSchema,
  bucket_secs: z.number().int().min(1),
  online_since: unixTime,
  points: z.array(z.strictObject({ start: unixTime, count, sat: sats })).min(1).max(60),
});
export type Series = z.infer<typeof SeriesSchema>;

const SweepSchema = z.strictObject({
  enabled: z.boolean(),
  mode: SweepModeSchema,
  threshold_sat: sats,
  max_fee_rate_sat_vb: count,
  min_anonymity_set: count,
});

export const SettingsSchema = z.strictObject({
  name: text(100),
  relays: z.array(z.string().max(200)).min(1).max(8),
  /** Relays only some keys use (relay address to key ids); the rest serve every key. */
  relay_keys: z.record(z.string().max(200), keyIds),
  /** Names shown for relays (relay address to name), such as the I2P name a relay was looked up by. */
  relay_names: z.record(z.string().max(200), text(60)),
  public_invoicing: z.boolean(),
  pow_bits: z.number().int().min(0).max(64),
  pow_window_secs: count,
  min_confirmations: z.number().int().min(1).max(144),
  default_expiry_secs: count,
  max_expiry_secs: count,
  min_amount_sat: sats,
  max_amount_sat: sats,
  max_open_invoices: count,
  max_invoices_per_day: count,
  rate_global_per_min: count,
  rate_per_key_per_min: count,
  rate_requests_per_min: count,
  rate_requests_per_key_per_min: count,
  poll_secs: count,
  late_grace_secs: count,
  proxies: ProxySettingsSchema,
  sweep: SweepSchema,
});
export type Settings = z.infer<typeof SettingsSchema>;

export const OperatorSchema = z.strictObject({
  pubkey: hexKey,
  label: text(60),
  source: z.enum(['environment', 'dashboard']),
  added_at: unixTime.nullable(),
});
export type Operator = z.infer<typeof OperatorSchema>;

export const SettingsViewSchema = z.strictObject({
  settings: SettingsSchema,
  defaults: SettingsSchema,
  overridden: z.array(z.string().max(60)).max(40),
  fixed: z.strictObject({
    network: z.string().max(20),
    electrum: z.string().max(300),
    electrum_transport: z.enum(['tcp', 'tls', 'tls-pinned']),
    first_address: z.string().max(100),
    announce: z.boolean(),
    keys: z.array(KeyInfoSchema).max(8),
    proxy_locked: z.boolean(),
  }),
  operators: z.array(OperatorSchema).max(200),
  restart_pending: z.boolean(),
  warnings: z.array(shortText).max(20),
  platform: PlatformSchema.optional(),
});
export type SettingsView = z.infer<typeof SettingsViewSchema>;

export const ControlResultSchema = z.strictObject({ paused: z.boolean(), restart_pending: z.boolean() });
export type ControlResult = z.infer<typeof ControlResultSchema>;

export const BackupSchema = z.strictObject({
  file: z.string().regex(/^deadhop-\d{12}-\d{3}\.sqlite$/),
  size_bytes: count,
  created_at: unixTime,
});
export type Backup = z.infer<typeof BackupSchema>;

/** The service keeps 10; the bound leaves room for a host that kept more. */
export const BackupListSchema = z.strictObject({ backups: z.array(BackupSchema).max(100) });
export type BackupList = z.infer<typeof BackupListSchema>;

export const WipeResultSchema = z.strictObject({ deleted: count, backup: BackupSchema });
export type WipeResult = z.infer<typeof WipeResultSchema>;

export const AuditLogSchema = z.strictObject({
  entries: z
    .array(
      z.strictObject({
        at: unixTime,
        actor: z.string().max(64),
        action: z.string().max(40),
        detail: z.string().max(4000),
      }),
    )
    .max(200),
});
export type AuditLog = z.infer<typeof AuditLogSchema>;

// ---- Invoice keys -----------------------------------------------------------

/** One key's invoices: counts by status and the sums paid. */
export const KeyTotalsSchema = z.strictObject({
  key: z.string().max(40),
  pending: count,
  detected: count,
  confirmed: count,
  expired: count,
  confirmed_sat: sats,
  detected_sat: sats,
  last_paid_at: unixTime.nullable(),
});
export type KeyTotals = z.infer<typeof KeyTotalsSchema>;

/** An invoice key: the original one (`invoices`) or one an operator added. */
export const InvoiceKeyInfoSchema = z.strictObject({
  id: z.string().min(1).max(40),
  label: text(60),
  description: text(200),
  color: z.number().int().min(0).max(255),
  name: text(100),
  public_invoicing: z.boolean(),
  announce: z.boolean(),
  created_at: unixTime,
  created_by: z.union([hexKey, z.literal('')]),
  archived_at: unixTime.nullable(),
  /** Hex; empty until the service has loaded it. */
  pubkey: z.union([hexKey, z.literal('')]),
  original: z.boolean(),
  relays: z.array(z.string().max(200)).max(8),
  totals: KeyTotalsSchema,
});
export type InvoiceKeyInfo = z.infer<typeof InvoiceKeyInfoSchema>;

export const InvoiceKeyListSchema = z.strictObject({
  keys: z.array(InvoiceKeyInfoSchema).max(64),
  /** Invoice keys that can be in use at once, the original one included. */
  max_keys: count,
  /** The start of the period the totals cover. */
  since: unixTime,
});
export type InvoiceKeyList = z.infer<typeof InvoiceKeyListSchema>;

// ---- Spam shield and address pool -----------------------------------------
// Their own tools (`get_shield`, `update_shield`, `update_address_pool`): an
// older service does not have them, and the dashboard then hides the shield.
// Numbers are bounded by their wire types, not by policy: a value the policy
// later widens must not make the whole shield disappear.

const u8 = z.number().int().min(0).max(255);
const u32 = z.number().int().min(0).max(4_294_967_295);
const ratio = z.number().min(0);

export const ShieldStateSchema = z.enum(['calm', 'challenging', 'cooling']);
export type ShieldState = z.infer<typeof ShieldStateSchema>;

export const PuzzleKindSchema = z.enum(['characters', 'upright', 'odd', 'count']);
export type PuzzleKind = z.infer<typeof PuzzleKindSchema>;

export const ShieldSettingsSchema = z.strictObject({
  mode: z.enum(['auto', 'always', 'never']),
  sensitivity: z.enum(['low', 'normal', 'high']),
  cooldown_secs: count,
  pass_secs: count,
  pass_invoices: u32,
  puzzles: z.array(PuzzleKindSchema).max(4),
  random: z.boolean(),
  /** 0: no work route. */
  work_bits: u8,
  /** 0: every invoice gets a new address. */
  address_pool: u32,
});
export type ShieldSettings = z.infer<typeof ShieldSettingsSchema>;

export const ShieldStatusSchema = z.strictObject({
  state: ShieldStateSchema,
  detected: ShieldStateSchema,
  since: unixTime,
  level: u8,
  baseline_per_hour: ratio,
  signals: z.strictObject({
    rate_ratio: ratio,
    rate_raised: z.boolean(),
    unpaid_share: z.number().min(0).max(1).nullable(),
    unpaid_raised: z.boolean(),
    watched: count,
    watch_raised: z.boolean(),
  }),
  counts: z.strictObject({ challenged: count, passed_puzzle: count, passed_work: count, wrong: count, refused: count }),
  hold: z.strictObject({ up: z.boolean(), until: unixTime }).nullable(),
  /** A point a minute over the last 6 hours; minutes with nothing are left out. */
  series: z.array(z.strictObject({ at: unixTime, attempts: u32, admitted: u32 })).max(1000),
});
export type ShieldStatus = z.infer<typeof ShieldStatusSchema>;

export const AddressPoolSchema = z.strictObject({ size: u32, members: count, busy: count, retired: count, reused: count });
export type AddressPool = z.infer<typeof AddressPoolSchema>;

export const ShieldViewSchema = z.strictObject({
  status: ShieldStatusSchema,
  settings: ShieldSettingsSchema,
  defaults: ShieldSettingsSchema,
  pool: AddressPoolSchema,
});
export type ShieldView = z.infer<typeof ShieldViewSchema>;

// ---- The gap limit a wallet needs ------------------------------------------
// Its own tool (`get_address_gap`): an older service does not have it, and the
// Overview then leaves the line out.

export const AddressGapSchema = z.strictObject({
  /** Addresses handed out so far. */
  addresses_created: u32,
  /** Addresses with a confirmed payment. */
  paid_addresses: u32,
  /** The highest of those; null until a payment confirms. */
  last_paid_index: u32.nullable(),
  /** The smallest gap limit with which a wallet finds every address handed out so far. */
  gap_limit_needed: u32,
});
export type AddressGap = z.infer<typeof AddressGapSchema>;

// ---- Address recycling -----------------------------------------------------
// Its own tools (`get_address_recycling`, `update_address_recycling`,
// `get_address_story`): an older service does not have them, and the parts
// that use them stay hidden.

export const RecycleSettingsSchema = z.strictObject({
  /** Recycle the addresses of invoices made while the shield was up, never paid. */
  spam: z.boolean(),
  /** Recycle the address of any invoice never paid, after the quarantine. */
  unpaid: z.boolean(),
  /** For `unpaid`: seconds after the late grace before an address goes out again. */
  quarantine_secs: count,
});
export type RecycleSettings = z.infer<typeof RecycleSettingsSchema>;

export const AddressRecyclingSchema = z.strictObject({
  settings: RecycleSettingsSchema,
  defaults: RecycleSettingsSchema,
  counts: z.strictObject({ handed_out: count, queued: count, armed: count, dropped: count }),
});
export type AddressRecycling = z.infer<typeof AddressRecyclingSchema>;

export const StoryInvoiceSchema = z.strictObject({
  id: z.string().max(128),
  amount_sat: count,
  status: StatusSchema,
  received_sat: count,
  created_at: unixTime,
  expires_at: unixTime,
  /** The invoice that had the address before this one, when it was recycled. */
  recycled_from: z.string().max(128).nullable(),
});
export type StoryInvoice = z.infer<typeof StoryInvoiceSchema>;

export const AddressStorySchema = z.strictObject({
  /** Every invoice the address was given to, oldest first. */
  invoices: z.array(StoryInvoiceSchema).max(10_000),
  /** Its place in the recycling queue, if it is there. */
  queued: z.strictObject({ rule: z.string().max(32), checked_at: unixTime.nullable(), dropped: z.boolean() }).nullable(),
});
export type AddressStory = z.infer<typeof AddressStorySchema>;
