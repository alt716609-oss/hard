import fs from 'node:fs';
import path from 'node:path';

export interface StoredPetItem {
  id: string;
  name: string;
  rarity: 'Titanic' | 'Huge' | 'Exclusive';
  value: number;
  imageUrl?: string;
  accentColor: string;
}

export type StoredUserRole = 'Owner' | 'Admin' | 'Moderator' | 'Helper' | 'VIP' | 'Player';

export interface StoredUserPermissions {
  canMute?: boolean;
  canWarn?: boolean;
  canBan?: boolean;
  canManageInventory?: boolean;
  canManageTrades?: boolean;
  canManageRoles?: boolean;
  canAccessOwnerPanel?: boolean;
}

export interface StoredUserWarning {
  id: string;
  reason: string;
  issuedBy: string;
  issuedAtMs: number;
  sentToDiscord?: boolean;
  discordDeliveryNote?: string;
}

export interface DiscordLinkedProfile {
  discordId: string;
  discordUsername: string;
  discordDisplayName: string;
  discordAvatarUrl: string;
  firebaseUid?: string;
  robloxId: number;
  robloxUsername: string;
  displayName: string;
  avatarUrl: string;
  email?: string;
  level: number;
  xpPercent: number;
  rank: StoredUserRole;
  role?: StoredUserRole;
  permissions?: StoredUserPermissions;
  isMuted?: boolean;
  mutedUntilMs?: number;
  muteReason?: string;
  isBanned?: boolean;
  banReason?: string;
  warnings?: StoredUserWarning[];
  gems: number;
  inventory: StoredPetItem[];
  totalWagered: number;
  netProfit: number;
  biggestWin: number;
  played: number;
  won: number;
  lost: number;
  isVerified: boolean;
  verificationMethod?: string;
  guildJoined: boolean;
  mergedIntoFirebaseUid?: string;
  updatedAtMs: number;
}

export interface RegisteredUserSnapshot {
  uid: string;
  authProvider: 'google' | 'discord' | 'roblox';
  email?: string;
  robloxId: number;
  robloxUsername: string;
  displayName: string;
  avatarUrl: string;
  rank: StoredUserRole;
  role?: StoredUserRole;
  permissions?: StoredUserPermissions;
  isMuted?: boolean;
  mutedUntilMs?: number;
  muteReason?: string;
  isBanned?: boolean;
  banReason?: string;
  warnings?: StoredUserWarning[];
  gems: number;
  inventory: StoredPetItem[];
  totalWagered: number;
  netProfit: number;
  biggestWin: number;
  played: number;
  won: number;
  lost: number;
  isVerified: boolean;
  verificationMethod?: string;
  discordId?: string;
  discordUsername?: string;
  discordAvatarUrl?: string;
  discordGuildJoined?: boolean;
  updatedAtMs: number;
}

export interface DiscordTicketTrade {
  id: string;
  uid: string;
  firebaseUid?: string;
  discordId: string;
  discordUsername: string;
  robloxId: number;
  robloxUsername: string;
  type: 'deposit' | 'withdraw_items' | 'withdraw_gems';
  note?: string;
  items: StoredPetItem[];
  gemAmount: number;
  status: 'pending' | 'in_trade' | 'completed' | 'declined';
  handledBy?: string;
  handledVia?: 'discord' | 'onsite';
  ticketChannelId?: string;
  ticketMessageId?: string;
  ticketUrl?: string;
  settledInFirebase: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DiscordStoredTransaction {
  id: string;
  discordId: string;
  type: string;
  description: string;
  amount: number;
  status: 'Confirmed' | 'Pending';
  createdAtMs: number;
}

export interface DiscordBotSettings {
  ownerOnlyTickets: boolean;
}

interface DiscordStoreData {
  profilesByDiscordId: Record<string, DiscordLinkedProfile>;
  profilesByRobloxId: Record<string, DiscordLinkedProfile>;
  registeredUsersByUid: Record<string, RegisteredUserSnapshot>;
  tradesById: Record<string, DiscordTicketTrade>;
  transactionsByDiscordId: Record<string, DiscordStoredTransaction[]>;
  transactionsByRobloxId: Record<string, DiscordStoredTransaction[]>;
  botSettings: DiscordBotSettings;
}

const DATA_DIR = process.env['VERCEL']
  ? path.join('/tmp', 'ps99flip-data')
  : path.resolve(process.cwd(), '.ps99flip-data');
const STORE_PATH = path.join(DATA_DIR, 'discord-store.json');

const DEFAULT_STORE: DiscordStoreData = {
  profilesByDiscordId: {},
  profilesByRobloxId: {},
  registeredUsersByUid: {},
  tradesById: {},
  transactionsByDiscordId: {},
  transactionsByRobloxId: {},
  botSettings: {
    ownerOnlyTickets: true,
  },
};

function loadStoreFromDisk(): DiscordStoreData {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return structuredClone(DEFAULT_STORE);
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DiscordStoreData>;
    return {
      profilesByDiscordId: parsed.profilesByDiscordId || {},
      profilesByRobloxId: parsed.profilesByRobloxId || {},
      registeredUsersByUid: parsed.registeredUsersByUid || {},
      tradesById: parsed.tradesById || {},
      transactionsByDiscordId: parsed.transactionsByDiscordId || {},
      transactionsByRobloxId: parsed.transactionsByRobloxId || {},
      botSettings: {
        ownerOnlyTickets: parsed.botSettings?.ownerOnlyTickets !== false,
      },
    };
  } catch {
    return structuredClone(DEFAULT_STORE);
  }
}

const globalStoreRef = globalThis as typeof globalThis & {
  __ps99DiscordStore?: DiscordStoreData;
};

function getStore(): DiscordStoreData {
  if (!globalStoreRef.__ps99DiscordStore) {
    globalStoreRef.__ps99DiscordStore = loadStoreFromDisk();
  }
  return globalStoreRef.__ps99DiscordStore;
}

function persistStore(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(getStore(), null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.error('Failed to persist Discord store:', err);
  }
}

export function sanitizeStoredPet(pet: any): StoredPetItem {
  const out: StoredPetItem = {
    id: String(pet?.id || `pet-${Date.now()}`).slice(0, 128),
    name: String(pet?.name || 'PS99 Pet').slice(0, 64),
    rarity: pet?.rarity === 'Titanic' ? 'Titanic' : pet?.rarity === 'Exclusive' ? 'Exclusive' : 'Huge',
    value: Math.max(0, Math.round(Number(pet?.value) || 0)),
    accentColor: typeof pet?.accentColor === 'string' ? pet.accentColor.slice(0, 24) : '#38bdf8',
  };
  if (typeof pet?.imageUrl === 'string' && pet.imageUrl.trim()) {
    out.imageUrl = pet.imageUrl.trim().slice(0, 512);
  }
  return out;
}

export function getBotSettings(): DiscordBotSettings {
  return { ...getStore().botSettings };
}

export function updateBotSettings(next: Partial<DiscordBotSettings>): DiscordBotSettings {
  const store = getStore();
  if (typeof next.ownerOnlyTickets === 'boolean') {
    store.botSettings.ownerOnlyTickets = next.ownerOnlyTickets;
  }
  persistStore();
  return { ...store.botSettings };
}

export function getDiscordProfile(discordId: string): DiscordLinkedProfile | null {
  return getStore().profilesByDiscordId[discordId] || null;
}

export function getRobloxProfile(robloxId: number): DiscordLinkedProfile | null {
  if (!Number.isInteger(robloxId) || robloxId <= 0) return null;
  const store = getStore();
  const direct = store.profilesByRobloxId[String(robloxId)];
  if (direct) return direct;
  const linkedDiscord = Object.values(store.profilesByDiscordId).find((p) => p.robloxId === robloxId);
  return linkedDiscord || null;
}

export function upsertDiscordProfile(
  discordId: string,
  patch: Partial<DiscordLinkedProfile> & {
    discordUsername?: string;
    discordDisplayName?: string;
    discordAvatarUrl?: string;
  }
): DiscordLinkedProfile {
  const store = getStore();
  const existing = store.profilesByDiscordId[discordId];
  const resolvedRobloxId = patch.robloxId ?? existing?.robloxId ?? 0;
  const existingRoblox =
    resolvedRobloxId > 0 ? store.profilesByRobloxId[String(resolvedRobloxId)] : undefined;
  const base = existing || existingRoblox;

  const resolvedRank = patch.role ?? patch.rank ?? base?.role ?? base?.rank ?? 'Player';
  const next: DiscordLinkedProfile = {
    discordId,
    discordUsername: patch.discordUsername ?? existing?.discordUsername ?? 'discord_user',
    discordDisplayName:
      patch.discordDisplayName ?? existing?.discordDisplayName ?? patch.discordUsername ?? 'Player',
    discordAvatarUrl: patch.discordAvatarUrl ?? existing?.discordAvatarUrl ?? '',
    firebaseUid: patch.firebaseUid ?? base?.firebaseUid,
    mergedIntoFirebaseUid: patch.mergedIntoFirebaseUid ?? base?.mergedIntoFirebaseUid,
    robloxId: resolvedRobloxId,
    robloxUsername: patch.robloxUsername ?? base?.robloxUsername ?? patch.discordUsername ?? existing?.discordUsername ?? 'Player',
    displayName: patch.displayName ?? base?.displayName ?? patch.discordDisplayName ?? 'Player',
    avatarUrl: patch.avatarUrl ?? base?.avatarUrl ?? patch.discordAvatarUrl ?? '',
    email: patch.email ?? base?.email,
    level: 0,
    xpPercent: 0,
    rank: resolvedRank,
    role: resolvedRank,
    permissions: patch.permissions ?? base?.permissions,
    isMuted: patch.isMuted ?? base?.isMuted ?? false,
    mutedUntilMs: patch.mutedUntilMs ?? base?.mutedUntilMs ?? 0,
    muteReason: patch.muteReason ?? base?.muteReason ?? '',
    isBanned: patch.isBanned ?? base?.isBanned ?? false,
    banReason: patch.banReason ?? base?.banReason ?? '',
    warnings: Array.isArray(patch.warnings) ? patch.warnings : (base?.warnings ?? []),
    gems: typeof patch.gems === 'number' ? Math.max(0, Math.round(patch.gems)) : (base?.gems ?? 0),
    inventory: Array.isArray(patch.inventory)
      ? patch.inventory.slice(0, 100).map(sanitizeStoredPet)
      : (base?.inventory ?? []),
    totalWagered: patch.totalWagered ?? base?.totalWagered ?? 0,
    netProfit: patch.netProfit ?? base?.netProfit ?? 0,
    biggestWin: patch.biggestWin ?? base?.biggestWin ?? 0,
    played: patch.played ?? base?.played ?? 0,
    won: patch.won ?? base?.won ?? 0,
    lost: patch.lost ?? base?.lost ?? 0,
    isVerified: patch.isVerified ?? base?.isVerified ?? false,
    verificationMethod: patch.verificationMethod ?? base?.verificationMethod ?? 'Discord Verified',
    guildJoined: patch.guildJoined ?? existing?.guildJoined ?? false,
    updatedAtMs: Date.now(),
  };
  store.profilesByDiscordId[discordId] = next;
  if (next.robloxId > 0) {
    store.profilesByRobloxId[String(next.robloxId)] = { ...next };
  }
  persistStore();
  return next;
}

export function upsertRobloxProfile(
  robloxId: number,
  patch: Partial<DiscordLinkedProfile>
): DiscordLinkedProfile {
  const store = getStore();
  const key = String(robloxId);
  const existingRoblox = store.profilesByRobloxId[key];
  const existingDiscord = Object.values(store.profilesByDiscordId).find((p) => p.robloxId === robloxId);
  const base = existingRoblox || existingDiscord;

  const resolvedRank = patch.role ?? patch.rank ?? base?.role ?? base?.rank ?? 'Player';
  const next: DiscordLinkedProfile = {
    discordId: patch.discordId ?? base?.discordId ?? '',
    discordUsername: patch.discordUsername ?? base?.discordUsername ?? '',
    discordDisplayName: patch.discordDisplayName ?? base?.discordDisplayName ?? '',
    discordAvatarUrl: patch.discordAvatarUrl ?? base?.discordAvatarUrl ?? '',
    firebaseUid: patch.firebaseUid ?? base?.firebaseUid,
    mergedIntoFirebaseUid: patch.mergedIntoFirebaseUid ?? base?.mergedIntoFirebaseUid,
    robloxId,
    robloxUsername: patch.robloxUsername ?? base?.robloxUsername ?? 'Player',
    displayName: patch.displayName ?? base?.displayName ?? patch.robloxUsername ?? 'Player',
    avatarUrl: patch.avatarUrl ?? base?.avatarUrl ?? '',
    email: patch.email ?? base?.email,
    level: 0,
    xpPercent: 0,
    rank: resolvedRank,
    role: resolvedRank,
    permissions: patch.permissions ?? base?.permissions,
    isMuted: patch.isMuted ?? base?.isMuted ?? false,
    mutedUntilMs: patch.mutedUntilMs ?? base?.mutedUntilMs ?? 0,
    muteReason: patch.muteReason ?? base?.muteReason ?? '',
    isBanned: patch.isBanned ?? base?.isBanned ?? false,
    banReason: patch.banReason ?? base?.banReason ?? '',
    warnings: Array.isArray(patch.warnings) ? patch.warnings : (base?.warnings ?? []),
    gems: typeof patch.gems === 'number' ? Math.max(0, Math.round(patch.gems)) : (base?.gems ?? 0),
    inventory: Array.isArray(patch.inventory)
      ? patch.inventory.slice(0, 100).map(sanitizeStoredPet)
      : (base?.inventory ?? []),
    totalWagered: patch.totalWagered ?? base?.totalWagered ?? 0,
    netProfit: patch.netProfit ?? base?.netProfit ?? 0,
    biggestWin: patch.biggestWin ?? base?.biggestWin ?? 0,
    played: patch.played ?? base?.played ?? 0,
    won: patch.won ?? base?.won ?? 0,
    lost: patch.lost ?? base?.lost ?? 0,
    isVerified: patch.isVerified ?? base?.isVerified ?? true,
    verificationMethod: patch.verificationMethod ?? base?.verificationMethod ?? 'Roblox Bio Verified',
    guildJoined: patch.guildJoined ?? base?.guildJoined ?? false,
    updatedAtMs: Date.now(),
  };

  store.profilesByRobloxId[key] = next;
  if (next.discordId && store.profilesByDiscordId[next.discordId]) {
    store.profilesByDiscordId[next.discordId] = { ...next };
  }
  persistStore();
  return next;
}

export function saveTradeTicket(trade: DiscordTicketTrade): DiscordTicketTrade {
  const store = getStore();
  store.tradesById[trade.id] = trade;
  persistStore();
  return trade;
}

export function getTradeTicket(tradeId: string): DiscordTicketTrade | null {
  return getStore().tradesById[tradeId] || null;
}

export function listTradesForDiscord(discordId: string): DiscordTicketTrade[] {
  const store = getStore();
  return Object.values(store.tradesById)
    .filter((t) => t.discordId === discordId)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, 30);
}

export function listTradesForRoblox(robloxId: number): DiscordTicketTrade[] {
  if (!Number.isInteger(robloxId) || robloxId <= 0) return [];
  const store = getStore();
  return Object.values(store.tradesById)
    .filter((t) => t.robloxId === robloxId)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, 30);
}

export function listAllTicketTrades(): DiscordTicketTrade[] {
  const store = getStore();
  return Object.values(store.tradesById)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, 100);
}

export function appendDiscordTransaction(
  discordId: string,
  tx: Omit<DiscordStoredTransaction, 'discordId'>
): void {
  const store = getStore();
  const list = store.transactionsByDiscordId[discordId] || [];
  list.unshift({ ...tx, discordId });
  store.transactionsByDiscordId[discordId] = list.slice(0, 50);
  persistStore();
}

export function listDiscordTransactions(discordId: string): DiscordStoredTransaction[] {
  return getStore().transactionsByDiscordId[discordId] || [];
}

export function listRobloxTransactions(robloxId: number): DiscordStoredTransaction[] {
  const store = getStore();
  const direct = store.transactionsByRobloxId[String(robloxId)] || [];
  const prof = getRobloxProfile(robloxId);
  if (prof?.discordId) {
    const discordTxs = store.transactionsByDiscordId[prof.discordId] || [];
    const seen = new Set(direct.map((t) => t.id));
    return [...direct, ...discordTxs.filter((t) => !seen.has(t.id))]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, 50);
  }
  return direct;
}

export function applyTradeStatusChange(
  tradeId: string,
  nextStatus: 'in_trade' | 'completed' | 'declined',
  handledBy: string,
  handledVia: 'discord' | 'onsite'
): DiscordTicketTrade | null {
  const store = getStore();
  const trade = store.tradesById[tradeId];
  if (!trade) return null;
  if (trade.status === 'completed' || trade.status === 'declined') {
    return trade;
  }

  trade.status = nextStatus;
  trade.handledBy = handledBy;
  trade.handledVia = handledVia;
  trade.updatedAtMs = Date.now();
  if (handledVia === 'onsite') {
    trade.settledInFirebase = true;
  }

  // Update the stored Discord-linked profile so Discord-only login reflects the credit/refund immediately
  const profile = store.profilesByDiscordId[trade.discordId];
  if (profile) {
    if (nextStatus === 'completed' && trade.type === 'deposit') {
      const addedPets = trade.items.map((p, idx) =>
        sanitizeStoredPet({
          ...p,
          id: `${p.id}-dep-${Date.now()}-${idx}`,
        })
      );
      const addedGems = Math.max(0, Math.round(Number(trade.gemAmount) || 0));
      const petVal = addedPets.reduce((a, p) => a + p.value, 0);

      // Only credit Discord store if this wasn't already synced from onsite profile
      if (handledVia === 'discord') {
        profile.gems = Math.max(0, profile.gems + addedGems);
        profile.inventory = [...addedPets, ...profile.inventory].slice(0, 100);
        profile.updatedAtMs = Date.now();

        const parts: string[] = [];
        if (addedPets.length > 0) parts.push(`${addedPets.length} pet(s)`);
        if (addedGems > 0) parts.push(`${addedGems.toLocaleString()} Gems`);
        appendDiscordTransaction(trade.discordId, {
          id: `dtx-${trade.id}`,
          type: 'deposit',
          description: `PS99 Deposit Confirmed in Discord (${parts.join(' + ') || 'Custom'})`,
          amount: petVal + addedGems,
          status: 'Confirmed',
          createdAtMs: Date.now(),
        });
      }
    } else if (nextStatus === 'declined' && handledVia === 'discord') {
      if (trade.type === 'withdraw_gems' && trade.gemAmount > 0) {
        profile.gems = Math.max(0, profile.gems + trade.gemAmount);
        profile.updatedAtMs = Date.now();
      } else if (trade.type === 'withdraw_items' && trade.items.length > 0) {
        profile.inventory = [...trade.items.map(sanitizeStoredPet), ...profile.inventory].slice(0, 100);
        profile.updatedAtMs = Date.now();
      }
    }
  }

  store.tradesById[tradeId] = trade;
  persistStore();
  return trade;
}

export function markTradeSettledInFirebase(tradeId: string): DiscordTicketTrade | null {
  const store = getStore();
  const trade = store.tradesById[tradeId];
  if (!trade) return null;
  trade.settledInFirebase = true;
  trade.updatedAtMs = Date.now();
  persistStore();
  return trade;
}

export function upsertRegisteredUserSnapshot(
  snapshot: Partial<RegisteredUserSnapshot> & { uid: string }
): RegisteredUserSnapshot {
  const store = getStore();
  const existing = store.registeredUsersByUid[snapshot.uid];
  const resolvedRole: StoredUserRole =
    snapshot.role || snapshot.rank || existing?.role || existing?.rank || 'Player';
  const next: RegisteredUserSnapshot = {
    uid: snapshot.uid,
    authProvider:
      snapshot.authProvider ||
      existing?.authProvider ||
      (snapshot.uid.startsWith('discord_')
        ? 'discord'
        : snapshot.uid.startsWith('roblox_')
          ? 'roblox'
          : 'google'),
    email: snapshot.email ?? existing?.email,
    robloxId: snapshot.robloxId ?? existing?.robloxId ?? 0,
    robloxUsername: snapshot.robloxUsername ?? existing?.robloxUsername ?? 'Player',
    displayName: snapshot.displayName ?? existing?.displayName ?? snapshot.robloxUsername ?? 'Player',
    avatarUrl: snapshot.avatarUrl ?? existing?.avatarUrl ?? '',
    rank: resolvedRole,
    role: resolvedRole,
    permissions: snapshot.permissions ?? existing?.permissions,
    isMuted: snapshot.isMuted ?? existing?.isMuted ?? false,
    mutedUntilMs: snapshot.mutedUntilMs ?? existing?.mutedUntilMs ?? 0,
    muteReason: snapshot.muteReason ?? existing?.muteReason ?? '',
    isBanned: snapshot.isBanned ?? existing?.isBanned ?? false,
    banReason: snapshot.banReason ?? existing?.banReason ?? '',
    warnings: Array.isArray(snapshot.warnings) ? snapshot.warnings : (existing?.warnings ?? []),
    gems:
      typeof snapshot.gems === 'number' ? Math.max(0, Math.round(snapshot.gems)) : (existing?.gems ?? 0),
    inventory: Array.isArray(snapshot.inventory)
      ? snapshot.inventory.slice(0, 100).map(sanitizeStoredPet)
      : (existing?.inventory ?? []),
    totalWagered: snapshot.totalWagered ?? existing?.totalWagered ?? 0,
    netProfit: snapshot.netProfit ?? existing?.netProfit ?? 0,
    biggestWin: snapshot.biggestWin ?? existing?.biggestWin ?? 0,
    played: snapshot.played ?? existing?.played ?? 0,
    won: snapshot.won ?? existing?.won ?? 0,
    lost: snapshot.lost ?? existing?.lost ?? 0,
    isVerified: snapshot.isVerified ?? existing?.isVerified ?? false,
    verificationMethod: snapshot.verificationMethod ?? existing?.verificationMethod,
    discordId: snapshot.discordId ?? existing?.discordId,
    discordUsername: snapshot.discordUsername ?? existing?.discordUsername,
    discordAvatarUrl: snapshot.discordAvatarUrl ?? existing?.discordAvatarUrl,
    discordGuildJoined: snapshot.discordGuildJoined ?? existing?.discordGuildJoined,
    updatedAtMs: Date.now(),
  };
  store.registeredUsersByUid[snapshot.uid] = next;
  persistStore();
  return next;
}

function profileToRegisteredSnapshot(
  p: DiscordLinkedProfile,
  fallbackUid: string,
  authProvider: 'google' | 'discord' | 'roblox'
): RegisteredUserSnapshot {
  const role = p.role || p.rank || 'Player';
  return {
    uid: fallbackUid,
    authProvider,
    email: p.email,
    robloxId: p.robloxId || 0,
    robloxUsername: p.robloxUsername || p.discordUsername || 'Player',
    displayName: p.displayName || p.discordDisplayName || p.robloxUsername || 'Player',
    avatarUrl: p.avatarUrl || p.discordAvatarUrl || '',
    rank: role,
    role,
    permissions: p.permissions,
    isMuted: Boolean(p.isMuted),
    mutedUntilMs: p.mutedUntilMs || 0,
    muteReason: p.muteReason || '',
    isBanned: Boolean(p.isBanned),
    banReason: p.banReason || '',
    warnings: Array.isArray(p.warnings) ? p.warnings : [],
    gems: Math.max(0, Math.round(Number(p.gems) || 0)),
    inventory: Array.isArray(p.inventory) ? p.inventory : [],
    totalWagered: Math.max(0, Math.round(Number(p.totalWagered) || 0)),
    netProfit: Math.round(Number(p.netProfit) || 0),
    biggestWin: Math.max(0, Math.round(Number(p.biggestWin) || 0)),
    played: Math.max(0, Math.round(Number(p.played) || 0)),
    won: Math.max(0, Math.round(Number(p.won) || 0)),
    lost: Math.max(0, Math.round(Number(p.lost) || 0)),
    isVerified: Boolean(p.isVerified),
    verificationMethod: p.verificationMethod,
    discordId: p.discordId || undefined,
    discordUsername: p.discordUsername || undefined,
    discordAvatarUrl: p.discordAvatarUrl || undefined,
    discordGuildJoined: p.guildJoined,
    updatedAtMs: p.updatedAtMs || Date.now(),
  };
}

export function listAllStoredUsers(): RegisteredUserSnapshot[] {
  const store = getStore();
  const byUid = new Map<string, RegisteredUserSnapshot>();

  for (const reg of Object.values(store.registeredUsersByUid)) {
    byUid.set(reg.uid, reg);
  }

  for (const dp of Object.values(store.profilesByDiscordId)) {
    const uid = dp.mergedIntoFirebaseUid || dp.firebaseUid || `discord_${dp.discordId}`;
    if (!byUid.has(uid)) {
      byUid.set(
        uid,
        profileToRegisteredSnapshot(
          dp,
          uid,
          uid.startsWith('discord_') ? 'discord' : 'google'
        )
      );
    }
  }

  for (const rp of Object.values(store.profilesByRobloxId)) {
    const uid =
      rp.mergedIntoFirebaseUid ||
      rp.firebaseUid ||
      (rp.discordId ? `discord_${rp.discordId}` : `roblox_${rp.robloxId}`);
    if (!byUid.has(uid)) {
      byUid.set(
        uid,
        profileToRegisteredSnapshot(
          rp,
          uid,
          uid.startsWith('roblox_') ? 'roblox' : uid.startsWith('discord_') ? 'discord' : 'google'
        )
      );
    }
  }

  return Array.from(byUid.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function findStoredUserByUid(uid: string): RegisteredUserSnapshot | null {
  const all = listAllStoredUsers();
  return all.find((u) => u.uid === uid) || null;
}

export function updateStoredUserFields(
  uid: string,
  patch: Partial<RegisteredUserSnapshot>
): RegisteredUserSnapshot | null {
  const store = getStore();
  const existing = findStoredUserByUid(uid);
  if (!existing) return null;

  const nextRole: StoredUserRole = patch.role ?? patch.rank ?? existing.role ?? existing.rank ?? 'Player';
  const updated: RegisteredUserSnapshot = {
    ...existing,
    ...patch,
    uid: existing.uid,
    rank: nextRole,
    role: nextRole,
    updatedAtMs: Date.now(),
  };

  store.registeredUsersByUid[uid] = updated;

  const dId = updated.discordId || (uid.startsWith('discord_') ? uid.slice('discord_'.length) : '');
  if (dId && store.profilesByDiscordId[dId]) {
    store.profilesByDiscordId[dId] = {
      ...store.profilesByDiscordId[dId],
      rank: updated.rank,
      role: updated.role,
      permissions: updated.permissions,
      isMuted: updated.isMuted,
      mutedUntilMs: updated.mutedUntilMs,
      muteReason: updated.muteReason,
      isBanned: updated.isBanned,
      banReason: updated.banReason,
      warnings: updated.warnings,
      gems: updated.gems,
      inventory: updated.inventory,
      updatedAtMs: Date.now(),
    };
  }

  const rId =
    updated.robloxId > 0
      ? String(updated.robloxId)
      : uid.startsWith('roblox_')
        ? uid.slice('roblox_'.length)
        : '';
  if (rId && store.profilesByRobloxId[rId]) {
    store.profilesByRobloxId[rId] = {
      ...store.profilesByRobloxId[rId],
      rank: updated.rank,
      role: updated.role,
      permissions: updated.permissions,
      isMuted: updated.isMuted,
      mutedUntilMs: updated.mutedUntilMs,
      muteReason: updated.muteReason,
      isBanned: updated.isBanned,
      banReason: updated.banReason,
      warnings: updated.warnings,
      gems: updated.gems,
      inventory: updated.inventory,
      updatedAtMs: Date.now(),
    };
  }

  persistStore();
  return updated;
}

export function modifyStoredUserInventory(
  uid: string,
  action: 'add' | 'remove',
  petOrId: StoredPetItem | string
): RegisteredUserSnapshot | null {
  const existing = findStoredUserByUid(uid);
  if (!existing) return null;

  let nextInventory: StoredPetItem[];
  if (action === 'add' && typeof petOrId === 'object') {
    const cleanPet = sanitizeStoredPet(petOrId);
    nextInventory = [cleanPet, ...existing.inventory].slice(0, 100);
  } else if (action === 'remove' && typeof petOrId === 'string') {
    nextInventory = existing.inventory.filter((p) => p.id !== petOrId);
  } else {
    nextInventory = existing.inventory;
  }

  return updateStoredUserFields(uid, { inventory: nextInventory });
}

export function adjustStoredUserGems(uid: string, delta: number): RegisteredUserSnapshot | null {
  const existing = findStoredUserByUid(uid);
  if (!existing) return null;
  const nextGems = Math.max(0, Math.round((existing.gems || 0) + delta));
  return updateStoredUserFields(uid, { gems: nextGems });
}

