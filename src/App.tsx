import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User as FirebaseUser } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type {
  ActivePage,
  ChatMessage,
  CoinSide,
  CoinflipGame,
  DiceColor,
  DiceDuelMode,
  DiceRoom,
  JackpotEntry,
  JackpotRound,
  LeaderboardEntry,
  NotificationItem,
  PetItem,
  RainPoolState,
  SiteConfig,
  TaxTreasuryHistoryItem,
  TaxTreasuryState,
  TradeRequest,
  TransactionRecord,
  UserPermissions,
  UserProfile,
  UserRole,
  UserWarning,
} from './types';
import {
  DEFAULT_SITE_CONFIG,
  OWNER_USERNAME,
  formatGems,
  isOwnerUser,
  sanitizePetForFirestore,
} from './data/mockData';
import {
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isOwnerEmail,
  testFirestoreConnection,
} from './firebase';
import {
  buildDiscordHeaders,
  claimPendingDiscordHashSession,
  clearDiscordSessionToken,
  fetchDiscordAuthStatus,
  retryDiscordGuildJoin,
  startDiscordOAuthPopup,
  type DiscordSessionPayload,
} from './lib/discordOAuth';
import {
  buildRobloxHeaders,
  clearRobloxSessionToken,
  fetchRobloxAuthStatus,
  logoutRobloxSession,
  type RobloxSessionPayload,
} from './lib/robloxAuth';
import { computeMergedFirestorePatch } from './lib/progressMerge';
import {
  computeLevelProgress,
  computePvpTaxSplit,
  pickWeightedJackpotWinner,
  rollClassicDuelRound,
  rollColorDuelRound,
} from './lib/arenaMath';
import {
  canOpenStaffPanel,
  hasStaffCapability,
  isUserActivelyMuted,
  normalizeUserRole,
} from './lib/staffUtils';
import {
  buildTestBotCoinflipPayload,
  buildTestBotDicePayload,
  buildTestBotJackpotEntry,
  computeTestBotGemGrant,
  filterCoinflipsForViewer,
  filterJackpotForViewer,
  filterRoomsForViewer,
  isBotMatch,
  isBotUid,
} from './lib/testBot';
import { isSfxMuted, playClick, playGemGrant, playSuccessChime, setSfxMuted } from './lib/soundFx';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { CelebrationBurst } from './components/CelebrationBurst';
import { Navbar } from './components/Navbar';
import { NAV_ITEMS } from './components/LeftSidebar';
import { LiveChatSidebar } from './components/LiveChatSidebar';
import { HomeView } from './components/HomeView';
import { DiceDuelsView } from './components/DiceDuelsView';
import { CoinflipView } from './components/CoinflipView';
import { JackpotView } from './components/JackpotView';
import {
  FairnessView,
  ProfileFullView,
  RewardsView,
  WagerRaceView,
} from './components/OtherViews';
import { OwnerPanelView, type TestBotPostPayload } from './components/OwnerPanelView';
import { WalletModal } from './components/modals/WalletModal';
import { DepositModal } from './components/modals/DepositModal';
import { WithdrawModal } from './components/modals/WithdrawModal';
import { ProfileModal } from './components/modals/ProfileModal';
import { DiceMatchModal } from './components/modals/DiceMatchModal';
import { CoinflipMatchModal } from './components/modals/CoinflipMatchModal';
import { PvPWagerModal } from './components/modals/PvPWagerModal';
import { AuthModal } from './components/modals/AuthModal';
import {
  ChatRulesModal,
  DiscordModal,
  SettingsModal,
  TransactionHistoryModal,
} from './components/modals/UtilityModals';

function formatTimestamp(ts: unknown): string {
  if (!ts) return 'Just now';
  if (typeof (ts as Timestamp)?.toDate === 'function') {
    return (ts as Timestamp).toDate().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return 'Just now';
}

function toMillis(ts: unknown): number {
  if (!ts) return Date.now();
  if (typeof (ts as Timestamp)?.toMillis === 'function') {
    return (ts as Timestamp).toMillis();
  }
  return Date.now();
}

function isPermissionDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('permission-denied') || msg.includes('missing or insufficient permissions');
}

function mapRawPermissions(raw: unknown): UserPermissions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const mapped: UserPermissions = {};
  if (typeof r.canMute === 'boolean') mapped.canMute = r.canMute;
  if (typeof r.canWarn === 'boolean') mapped.canWarn = r.canWarn;
  if (typeof r.canBan === 'boolean') mapped.canBan = r.canBan;
  if (typeof r.canManageInventory === 'boolean') mapped.canManageInventory = r.canManageInventory;
  if (typeof r.canManageTrades === 'boolean') mapped.canManageTrades = r.canManageTrades;
  if (typeof r.canManageRoles === 'boolean') mapped.canManageRoles = r.canManageRoles;
  if (typeof r.canAccessOwnerPanel === 'boolean') mapped.canAccessOwnerPanel = r.canAccessOwnerPanel;
  return mapped;
}

function mapRawWarnings(raw: unknown): UserWarning[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
    .map((w) => ({
      id: String(w.id || `warn-${Date.now()}`),
      reason: String(w.reason || ''),
      issuedBy: String(w.issuedBy || 'Staff'),
      issuedAtMs: Number(w.issuedAtMs || w.createdAtMs || Date.now()),
      sentToDiscord: Boolean(w.sentToDiscord),
      discordDeliveryNote:
        typeof w.discordDeliveryNote === 'string'
          ? w.discordDeliveryNote
          : typeof w.discordDmError === 'string'
            ? w.discordDmError
            : undefined,
    }));
}

function mapUserDocToProfile(
  uid: string,
  d: Record<string, unknown>,
  defaultProvider: 'google' | 'discord' | 'roblox' = 'google'
): UserProfile {
  const roleVal = d.role || d.rank;
  const normalizedRole = normalizeUserRole(roleVal);
  return {
    uid,
    authProvider:
      d.authProvider === 'discord'
        ? 'discord'
        : d.authProvider === 'roblox'
          ? 'roblox'
          : uid.startsWith('discord_')
            ? 'discord'
            : uid.startsWith('roblox_')
              ? 'roblox'
              : defaultProvider,
    id: Number(d.robloxId || 0),
    robloxId: Number(d.robloxId || 0),
    username: String(d.robloxUsername || d.username || 'Player'),
    robloxUsername: String(d.robloxUsername || d.username || 'Player'),
    displayName: String(d.displayName || d.robloxUsername || d.username || 'Player'),
    level: 0,
    xpPercent: 0,
    rank: normalizedRole,
    role: normalizedRole,
    permissions: mapRawPermissions(d.permissions),
    avatarUrl: String(d.avatarUrl || ''),
    gems: Math.max(0, Math.round(Number(d.gems) || 0)),
    inventory: Array.isArray(d.inventory) ? (d.inventory as PetItem[]) : [],
    totalWagered: Math.max(0, Math.round(Number(d.totalWagered) || 0)),
    netProfit: Math.round(Number(d.netProfit) || 0),
    biggestWin: Math.max(0, Math.round(Number(d.biggestWin) || 0)),
    played: Math.max(0, Math.round(Number(d.played) || 0)),
    won: Math.max(0, Math.round(Number(d.won) || 0)),
    lost: Math.max(0, Math.round(Number(d.lost) || 0)),
    isVerified: Boolean(d.isVerified),
    verificationMethod: typeof d.verificationMethod === 'string' ? d.verificationMethod : undefined,
    discordId: typeof d.discordId === 'string' && d.discordId ? d.discordId : undefined,
    discordUsername:
      typeof d.discordUsername === 'string' && d.discordUsername ? d.discordUsername : undefined,
    discordAvatarUrl:
      typeof d.discordAvatarUrl === 'string' && d.discordAvatarUrl ? d.discordAvatarUrl : undefined,
    discordGuildJoined:
      typeof d.discordGuildJoined === 'boolean'
        ? d.discordGuildJoined
        : typeof d.guildJoined === 'boolean'
          ? d.guildJoined
          : undefined,
    isMuted: Boolean(d.isMuted),
    mutedUntilMs: Number(d.mutedUntilMs || 0),
    muteReason: typeof d.muteReason === 'string' && d.muteReason ? d.muteReason : undefined,
    isBanned: Boolean(d.isBanned),
    banReason: typeof d.banReason === 'string' && d.banReason ? d.banReason : undefined,
    warnings: mapRawWarnings(d.warnings),
  };
}

type WagerModalState =
  | null
  | { mode: 'create-duel'; duelMode?: DiceDuelMode }
  | { mode: 'join-duel'; room: DiceRoom }
  | { mode: 'create-coinflip' }
  | { mode: 'join-coinflip'; game: CoinflipGame }
  | { mode: 'join-jackpot' };

const DEFAULT_TAX_TREASURY: TaxTreasuryState = {
  gems: 0,
  pets: [],
  totalTaxGemsCollected: 0,
  totalTaxPetsCollected: 0,
  giveawaysCount: 0,
  eventsCreated: 0,
  history: [],
};

const JACKPOT_COLORS = [
  '#f43f5e',
  '#38bdf8',
  '#f59e0b',
  '#10b981',
  '#a855f7',
  '#ec4899',
  '#14b8a6',
  '#f97316',
];

function randomHex64(): string {
  return Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

export default function App() {
  const [activePage, setActivePage] = useState<ActivePage>('home');
  const [diceModeFilter, setDiceModeFilter] = useState<'all' | DiceDuelMode>('all');
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [avatars, setAvatars] = useState<Record<number, string>>({});
  const [liveRapPets, setLiveRapPets] = useState<PetItem[]>([]);
  const [rapSource, setRapSource] = useState<'biggames' | 'fallback'>('fallback');
  const [selectedPetIds, setSelectedPetIds] = useState<string[]>([]);

  const [rooms, setRooms] = useState<DiceRoom[]>([]);
  const [coinflips, setCoinflips] = useState<CoinflipGame[]>([]);
  const [jackpots, setJackpots] = useState<JackpotRound[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [serverChatMessages, setServerChatMessages] = useState<ChatMessage[]>([]);
  const [rainPool, setRainPool] = useState<RainPoolState>({
    active: false,
    startedBy: null,
    potGems: 0,
    endsAtMs: 0,
    participantsCount: 0,
    joined: false,
  });
  const [joiningRain, setJoiningRain] = useState(false);
  const [userTrades, setUserTrades] = useState<TradeRequest[]>([]);
  const [allTrades, setAllTrades] = useState<TradeRequest[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [serverDirectoryUsers, setServerDirectoryUsers] = useState<UserProfile[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [siteConfig, setSiteConfig] = useState<SiteConfig>(DEFAULT_SITE_CONFIG);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  // Layout & Modals State
  const [chatOpen, setChatOpen] = useState(true);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [inspectedProfile, setInspectedProfile] = useState<UserProfile | null>(null);
  const [profilePageTarget, setProfilePageTarget] = useState<UserProfile | null>(null);
  const [activeMatchRoomId, setActiveMatchRoomId] = useState<string | null>(null);
  const [activeCoinflipId, setActiveCoinflipId] = useState<string | null>(null);
  const [wagerModal, setWagerModal] = useState<WagerModalState>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [transactionsOpen, setTransactionsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [discordOpen, setDiscordOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [discordSession, setDiscordSession] = useState<DiscordSessionPayload | null>(null);
  const [robloxSession, setRobloxSession] = useState<RobloxSessionPayload | null>(null);
  const [discordTickets, setDiscordTickets] = useState<TradeRequest[]>([]);
  const [celebrationTrigger, setCelebrationTrigger] = useState(0);
  const [sfxMuted, setSfxMutedState] = useState<boolean>(() => isSfxMuted());
  const [taxTreasury, setTaxTreasury] = useState<TaxTreasuryState>(DEFAULT_TAX_TREASURY);
  const [unclaimedTaxDropIds, setUnclaimedTaxDropIds] = useState<string[]>([]);

  const triggerCelebration = () => setCelebrationTrigger((c) => c + 1);
  const handleToggleSfx = () => setSfxMutedState(setSfxMuted(!sfxMuted));

  const settledRoomIdsRef = useRef<Set<string>>(new Set());
  const settledCoinflipIdsRef = useRef<Set<string>>(new Set());
  const settledJackpotIdsRef = useRef<Set<string>>(new Set());
  const settledDiscordTradeIdsRef = useRef<Set<string>>(new Set());
  const claimedTaxDropIdsRef = useRef<Set<string>>(new Set());

  const isOwner = useMemo(
    () =>
      isOwnerUser(
        user?.robloxUsername,
        fbUser?.email,
        user?.rank,
        user?.isVerified,
        user?.uid
      ),
    [user?.robloxUsername, fbUser?.email, user?.rank, user?.isVerified, user?.uid]
  );

  const canAccessPanel = useMemo(
    () => canOpenStaffPanel(user, fbUser?.email),
    [user, fbUser?.email]
  );

  const mergedDirectoryUsers = useMemo(() => {
    const map = new Map<string, UserProfile>();
    for (const su of serverDirectoryUsers) {
      map.set(su.uid, su);
    }
    for (const fu of allUsers) {
      const existing = map.get(fu.uid);
      map.set(fu.uid, existing ? { ...existing, ...fu } : fu);
    }
    if (user) {
      map.set(user.uid, user);
    }
    return Array.from(map.values());
  }, [allUsers, serverDirectoryUsers, user]);

  const buildAuthHeaders = async (
    extra: Record<string, string> = {}
  ): Promise<Record<string, string>> => {
    const h = buildRobloxHeaders(buildDiscordHeaders(extra));
    if (fbUser) {
      try {
        h['Authorization'] = `Bearer ${await fbUser.getIdToken()}`;
      } catch {
        // Ignore transient token lookup error
      }
    }
    return h;
  };

  const inventory = user?.inventory || [];
  const petRapTotal = useMemo(
    () => inventory.reduce((sum, pet) => sum + (Number(pet.value) || 0), 0),
    [inventory]
  );

  const activeMatchRoom = useMemo(
    () => rooms.find((r) => r.id === activeMatchRoomId) || null,
    [rooms, activeMatchRoomId]
  );

  const activeCoinflip = useMemo(
    () => coinflips.find((g) => g.id === activeCoinflipId) || null,
    [coinflips, activeCoinflipId]
  );

  const activeJackpot = useMemo(
    () => jackpots.find((j) => j.status === 'waiting') || null,
    [jackpots]
  );

  const recentJackpots = useMemo(
    () => jackpots.filter((j) => j.status === 'completed'),
    [jackpots]
  );

  const completedRooms = useMemo(
    () => rooms.filter((r) => r.status === 'completed'),
    [rooms]
  );

  const visibleRooms = useMemo(
    () => filterRoomsForViewer(rooms, isOwner),
    [rooms, isOwner]
  );

  const visibleCoinflips = useMemo(
    () => filterCoinflipsForViewer(coinflips, isOwner),
    [coinflips, isOwner]
  );

  const visibleCompletedRooms = useMemo(
    () => filterRoomsForViewer(completedRooms, isOwner),
    [completedRooms, isOwner]
  );

  const visibleActiveJackpot = useMemo(
    () => filterJackpotForViewer(activeJackpot, isOwner),
    [activeJackpot, isOwner]
  );

  const notify = (title: string, detail: string) => {
    setNotifications((prev) => [
      {
        id: `notif-${Date.now()}`,
        title,
        detail,
        time: 'Just now',
        read: false,
      },
      ...prev.slice(0, 19),
    ]);
    setToastMsg(`${title}: ${detail}`);
    setTimeout(() => {
      setToastMsg((curr) => (curr === `${title}: ${detail}` ? null : curr));
    }, 4000);
  };

  // Test Firestore connectivity on boot
  useEffect(() => {
    testFirestoreConnection();
  }, []);

  // Fetch live Big Games PS99 RAP catalog + real PNG images
  useEffect(() => {
    fetch('/api/ps99/rap')
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data?.pets) && data.pets.length > 0) {
          const palette = ['#f43f5e', '#38bdf8', '#a855f7', '#f59e0b', '#10b981'];
          const mapped: PetItem[] = data.pets.map((p: any, idx: number) => ({
            id: String(p.id),
            name: String(p.name),
            rarity: p.rarity === 'Titanic' ? 'Titanic' : p.rarity === 'Exclusive' ? 'Exclusive' : 'Huge',
            value: Math.round(Number(p.value) || 0),
            imageUrl: typeof p.imageUrl === 'string' ? p.imageUrl : undefined,
            accentColor: palette[idx % palette.length],
          }));
          setLiveRapPets(mapped);
          setRapSource(data.source === 'biggames' ? 'biggames' : 'fallback');
        }
      })
      .catch(() => {});
  }, []);

  // Sync live RAP & real Big Games PNGs onto Firebase user inventory when authenticated
  useEffect(() => {
    if (!fbUser || !user || liveRapPets.length === 0 || user.inventory.length === 0) return;
    const byName = new Map(liveRapPets.map((p) => [p.name.toLowerCase(), p]));
    let changed = false;
    const updatedInv = user.inventory.map((item) => {
      const liveMatch = byName.get(item.name.toLowerCase());
      if (!liveMatch) return item;
      const nextVal = liveMatch.value || item.value;
      const nextImg = liveMatch.imageUrl || item.imageUrl;
      if (nextVal !== item.value || nextImg !== item.imageUrl) {
        changed = true;
        return sanitizePetForFirestore({ ...item, value: nextVal, imageUrl: nextImg });
      }
      return item;
    });
    if (changed) {
      updateDoc(doc(db, 'users', fbUser.uid), {
        inventory: updatedInv,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
  }, [fbUser, liveRapPets, user]);

  // Helper to apply Discord-only session to UI state when Firebase Auth isn't signed in
  const applyDiscordSessionAsUser = (session: DiscordSessionPayload) => {
    if (!session.connected || !session.discordUser) return;
    const p = (session.profile || {}) as Record<string, unknown>;
    const dUser = session.discordUser;
    const mappedUser = mapUserDocToProfile(
      `discord_${dUser.id}`,
      {
        ...p,
        robloxUsername: String(p.robloxUsername || dUser.username || 'Player'),
        displayName: String(p.displayName || dUser.globalName || dUser.username || 'Player'),
        avatarUrl: String(p.avatarUrl || dUser.avatarUrl || ''),
        isVerified: p.isVerified ?? true,
        verificationMethod: String(p.verificationMethod || 'Discord Verified'),
        discordId: dUser.id,
        discordUsername: dUser.username,
        discordAvatarUrl: dUser.avatarUrl,
        discordGuildJoined:
          session.guildJoinStatus === 'joined' ||
          session.guildJoinStatus === 'already_member' ||
          Boolean(p.guildJoined),
      },
      'discord'
    );
    setUser(mappedUser);

    const mappedTrades: TradeRequest[] = Array.isArray(session.trades)
      ? session.trades.map((t: any) => ({
          id: String(t.id),
          uid: String(t.uid || mappedUser.uid),
          robloxId: Number(t.robloxId || 0),
          robloxUsername: String(t.robloxUsername || mappedUser.username),
          type: t.type,
          note: typeof t.note === 'string' ? t.note : undefined,
          items: Array.isArray(t.items) ? t.items : [],
          gemAmount: Math.max(0, Math.round(Number(t.gemAmount) || 0)),
          status: t.status || 'pending',
          handledBy: typeof t.handledBy === 'string' ? t.handledBy : undefined,
          handledVia: t.handledVia === 'discord' ? 'discord' : t.handledVia === 'onsite' ? 'onsite' : undefined,
          discordId: typeof t.discordId === 'string' ? t.discordId : dUser.id,
          discordUsername: typeof t.discordUsername === 'string' ? t.discordUsername : dUser.username,
          ticketChannelId: typeof t.ticketChannelId === 'string' ? t.ticketChannelId : undefined,
          ticketUrl: typeof t.ticketUrl === 'string' ? t.ticketUrl : undefined,
          createdAtText: t.createdAtMs
            ? new Date(Number(t.createdAtMs)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : 'Just now',
        }))
      : [];
    setUserTrades(mappedTrades);

    const mappedTx: TransactionRecord[] = Array.isArray(session.transactions)
      ? session.transactions.map((tx: any) => ({
          id: String(tx.id),
          uid: mappedUser.uid,
          type: tx.type || 'deposit',
          description: String(tx.description || ''),
          amount: Math.round(Number(tx.amount) || 0),
          status: tx.status === 'Pending' ? 'Pending' : 'Confirmed',
          timestamp: tx.createdAtMs
            ? new Date(Number(tx.createdAtMs)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : 'Just now',
        }))
      : [];
    setTransactions(mappedTx);
  };

  // Helper to apply Roblox-Bio-verified session when neither Firebase nor Discord is primary
  const applyRobloxSessionAsUser = (session: RobloxSessionPayload) => {
    if (!session.connected || !session.robloxUser) return;
    const p = (session.profile || {}) as Record<string, unknown>;
    const rUser = session.robloxUser;
    const mappedUser = mapUserDocToProfile(
      `roblox_${rUser.id}`,
      {
        ...p,
        robloxId: rUser.id,
        robloxUsername: String(p.robloxUsername || rUser.username || 'Player'),
        displayName: String(p.displayName || rUser.displayName || rUser.username || 'Player'),
        avatarUrl: String(p.avatarUrl || rUser.avatarUrl || ''),
        isVerified: p.isVerified ?? true,
        verificationMethod: String(
          p.verificationMethod || rUser.verificationMethod || 'Roblox Bio Verified'
        ),
      },
      'roblox'
    );
    setUser(mappedUser);

    const mappedTrades: TradeRequest[] = Array.isArray(session.trades)
      ? session.trades.map((t: any) => ({
          id: String(t.id),
          uid: String(t.uid || mappedUser.uid),
          robloxId: Number(t.robloxId || rUser.id),
          robloxUsername: String(t.robloxUsername || mappedUser.username),
          type: t.type,
          note: typeof t.note === 'string' ? t.note : undefined,
          items: Array.isArray(t.items) ? t.items : [],
          gemAmount: Math.max(0, Math.round(Number(t.gemAmount) || 0)),
          status: t.status || 'pending',
          handledBy: typeof t.handledBy === 'string' ? t.handledBy : undefined,
          handledVia: t.handledVia === 'discord' ? 'discord' : t.handledVia === 'onsite' ? 'onsite' : undefined,
          discordId: typeof t.discordId === 'string' ? t.discordId : undefined,
          discordUsername: typeof t.discordUsername === 'string' ? t.discordUsername : undefined,
          ticketChannelId: typeof t.ticketChannelId === 'string' ? t.ticketChannelId : undefined,
          ticketUrl: typeof t.ticketUrl === 'string' ? t.ticketUrl : undefined,
          createdAtText: t.createdAtMs
            ? new Date(Number(t.createdAtMs)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : 'Just now',
        }))
      : [];
    setUserTrades(mappedTrades);

    const mappedTx: TransactionRecord[] = Array.isArray(session.transactions)
      ? session.transactions.map((tx: any) => ({
          id: String(tx.id),
          uid: mappedUser.uid,
          type: tx.type || 'deposit',
          description: String(tx.description || ''),
          amount: Math.round(Number(tx.amount) || 0),
          status: tx.status === 'Pending' ? 'Pending' : 'Confirmed',
          timestamp: tx.createdAtMs
            ? new Date(Number(tx.createdAtMs)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : 'Just now',
        }))
      : [];
    setTransactions(mappedTx);
  };

  // Check Discord & Roblox sessions on mount (including hash claim fallback if popup opener was severed)
  useEffect(() => {
    claimPendingDiscordHashSession()
      .then((claimed) => {
        if (claimed?.connected) {
          setDiscordSession(claimed);
          return;
        }
        return fetchDiscordAuthStatus().then((status) => {
          if (status.connected) {
            setDiscordSession(status);
          }
        });
      })
      .catch(() => {});
    fetchRobloxAuthStatus()
      .then((status) => {
        if (status.connected) {
          setRobloxSession(status);
        }
      })
      .catch(() => {});
  }, []);

  // Poll Discord session status when logged in via Discord-only so Discord Owner confirmations update live
  useEffect(() => {
    if (fbUser || !discordSession?.connected) return;
    applyDiscordSessionAsUser(discordSession);
    const timer = window.setInterval(() => {
      fetchDiscordAuthStatus()
        .then((status) => {
          if (status.connected) {
            setDiscordSession(status);
            applyDiscordSessionAsUser(status);
          }
        })
        .catch(() => {});
    }, 8000);
    return () => window.clearInterval(timer);
  }, [fbUser, discordSession?.connected, discordSession?.discordUser?.id]);

  // Apply & refresh Roblox-only session when neither Firebase nor Discord is connected
  useEffect(() => {
    if (fbUser || discordSession?.connected || !robloxSession?.connected) return;
    applyRobloxSessionAsUser(robloxSession);
  }, [fbUser, discordSession?.connected, robloxSession?.connected, robloxSession?.robloxUser?.id]);

  // Listen to Firebase Auth state & auto-provision /users/{uid} + /siteConfig/main
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (current) => {
      setFbUser(current);
      if (!current) {
        setAllTrades([]);
        setAllUsers([]);
        setActivePage((prev) => (prev === 'owner-panel' ? 'home' : prev));
        const [latestDiscord, latestRoblox] = await Promise.all([
          fetchDiscordAuthStatus().catch(() => ({ connected: false }) as DiscordSessionPayload),
          fetchRobloxAuthStatus().catch(() => ({ connected: false }) as RobloxSessionPayload),
        ]);
        if (latestDiscord.connected) {
          setDiscordSession(latestDiscord);
          applyDiscordSessionAsUser(latestDiscord);
        } else if (latestRoblox.connected) {
          setRobloxSession(latestRoblox);
          applyRobloxSessionAsUser(latestRoblox);
        } else {
          setUser(null);
          setUserTrades([]);
          setTransactions([]);
        }
        return;
      }

      try {
        const userRef = doc(db, 'users', current.uid);
        const snap = await getDoc(userRef);
        const isEmailOwner = isOwnerEmail(current.email);

        if (!snap.exists()) {
          const initialUsername = isEmailOwner
            ? OWNER_USERNAME
            : current.displayName?.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20) || 'Player';
          await setDoc(userRef, {
            uid: current.uid,
            robloxId: 0,
            robloxUsername: initialUsername,
            displayName: current.displayName || initialUsername,
            avatarUrl: current.photoURL || '',
            level: 0,
            xpPercent: 0,
            rank: isEmailOwner ? 'Owner' : 'Player',
            gems: 0,
            inventory: [],
            totalWagered: 0,
            netProfit: 0,
            biggestWin: 0,
            played: 0,
            won: 0,
            lost: 0,
            isVerified: false,
            verificationMethod: 'Pending Roblox Link',
            updatedAt: serverTimestamp(),
          });

          await setDoc(doc(db, 'leaderboard', current.uid), {
            uid: current.uid,
            robloxId: 0,
            username: initialUsername,
            avatarUrl: current.photoURL || '',
            level: 0,
            totalWagered: 0,
            updatedAt: serverTimestamp(),
          });
        }

        if (isEmailOwner) {
          const cfgRef = doc(db, 'siteConfig', 'main');
          const cfgSnap = await getDoc(cfgRef);
          if (!cfgSnap.exists()) {
            await setDoc(cfgRef, {
              ...DEFAULT_SITE_CONFIG,
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${current.uid}`);
      }
    });
    return () => unsub();
  }, []);

  // Subscribe to public SiteConfig, Live Rooms, and Live Chat (re-attaches when auth state changes)
  useEffect(() => {
    const onPublicError = (err: unknown, op: OperationType, path: string) => {
      if (!fbUser && isPermissionDeniedError(err)) {
        return;
      }
      handleFirestoreError(err, op, path);
    };

    const unsubConfig = onSnapshot(
      doc(db, 'siteConfig', 'main'),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data();
          setSiteConfig({
            holderRobloxUsername: String(d.holderRobloxUsername || OWNER_USERNAME),
            tradeServerUrl: typeof d.tradeServerUrl === 'string' ? d.tradeServerUrl : '',
            queueOpen: d.queueOpen !== false,
            showHolidayLights: d.showHolidayLights === true,
          });
        }
      },
      (err) => onPublicError(err, OperationType.GET, 'siteConfig/main')
    );

    const roomsQuery = query(collection(db, 'rooms'), orderBy('createdAt', 'desc'), limit(40));
    const unsubRooms = onSnapshot(
      roomsQuery,
      (snap) => {
        const list: DiceRoom[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            createdByUid: String(d.createdByUid || ''),
            status: d.status || 'waiting',
            mode: d.mode === 'color' ? 'color' : 'classic',
            firstTo: Number(d.firstTo || 3),
            leftScore: Number(d.leftScore || 0),
            rightScore: Number(d.rightScore || 0),
            totalValue: Number(d.totalValue || 0),
            seedCommitment: String(d.seedCommitment || ''),
            clientSeed: String(d.clientSeed || ''),
            createdAtMs: toMillis(d.createdAt),
            leftPlayer: d.leftPlayer,
            rightPlayer: d.rightPlayer || null,
            rounds: Array.isArray(d.rounds) ? d.rounds : [],
          };
        });
        setRooms(list);
      },
      (err) => onPublicError(err, OperationType.LIST, 'rooms')
    );

    const coinflipsQuery = query(
      collection(db, 'coinflips'),
      orderBy('createdAt', 'desc'),
      limit(40)
    );
    const unsubCoinflips = onSnapshot(
      coinflipsQuery,
      (snap) => {
        const list: CoinflipGame[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            createdByUid: String(d.createdByUid || ''),
            status: d.status === 'completed' ? 'completed' : 'waiting',
            creatorSide: d.creatorSide === 'Sapphire' ? 'Sapphire' : 'Ruby',
            totalValue: Number(d.totalValue || 0),
            seedCommitment: String(d.seedCommitment || ''),
            clientSeed: String(d.clientSeed || ''),
            leftPlayer: d.leftPlayer,
            rightPlayer: d.rightPlayer || null,
            winnerSide: d.winnerSide || null,
            winnerUid: d.winnerUid || null,
            createdAtMs: toMillis(d.createdAt),
          };
        });
        setCoinflips(list);
      },
      (err) => onPublicError(err, OperationType.LIST, 'coinflips')
    );

    const jackpotsQuery = query(
      collection(db, 'jackpots'),
      orderBy('createdAt', 'desc'),
      limit(20)
    );
    const unsubJackpots = onSnapshot(
      jackpotsQuery,
      (snap) => {
        const list: JackpotRound[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            status: d.status === 'completed' ? 'completed' : 'waiting',
            totalValue: Number(d.totalValue || 0),
            endsAtMs: Number(d.endsAtMs || 0),
            seedCommitment: String(d.seedCommitment || ''),
            entries: Array.isArray(d.entries) ? d.entries : [],
            winnerUid: d.winnerUid || null,
            winnerUsername: d.winnerUsername || null,
            createdAtMs: toMillis(d.createdAt),
          };
        });
        setJackpots(list);
      },
      (err) => onPublicError(err, OperationType.LIST, 'jackpots')
    );

    const chatQuery = query(collection(db, 'chat'), orderBy('createdAt', 'desc'), limit(60));
    const unsubChat = onSnapshot(
      chatQuery,
      (snap) => {
        const msgs: ChatMessage[] = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              uid: String(d.uid || ''),
              userId: Number(d.robloxId || 0),
              username: String(d.username || 'Player'),
              level: 0,
              rankColor: String(d.rankColor || '#38bdf8'),
              avatarUrl: typeof d.avatarUrl === 'string' ? d.avatarUrl : undefined,
              text: String(d.text || ''),
              timestamp: formatTimestamp(d.createdAt),
              isOwner: Boolean(d.isOwner),
              isAnnouncement: Boolean(d.isAnnouncement),
              replyTo: d.replyTo || null,
            };
          })
          .reverse();
        setChatMessages(msgs);
      },
      (err) => onPublicError(err, OperationType.LIST, 'chat')
    );

    return () => {
      unsubConfig();
      unsubRooms();
      unsubCoinflips();
      unsubJackpots();
      unsubChat();
    };
  }, [fbUser?.uid]);

  // Poll server-hosted Discord/Roblox chat feed & live Rain Pool state
  useEffect(() => {
    let active = true;

    const loadServerChat = async () => {
      try {
        const res = await fetch('/api/discord/chat', {
          credentials: 'include',
          headers: buildRobloxHeaders(buildDiscordHeaders()),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (active && Array.isArray(data?.messages)) {
          setServerChatMessages(data.messages);
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    const loadRainStatus = async () => {
      try {
        const headers = buildRobloxHeaders(buildDiscordHeaders());
        if (fbUser) {
          headers['Authorization'] = `Bearer ${await fbUser.getIdToken()}`;
        }
        const res = await fetch('/api/rain/status', {
          credentials: 'include',
          headers,
        });
        if (!res.ok) return;
        const data = await res.json();
        if (active && data && (typeof data.active === 'boolean' || typeof data.potGems === 'number')) {
          setRainPool({
            active: Boolean(data.active),
            startedBy: typeof data.startedBy === 'string' ? data.startedBy : null,
            potGems: Math.max(0, Math.round(Number(data.potGems) || 0)),
            endsAtMs: Math.max(0, Math.round(Number(data.endsAtMs) || 0)),
            participantsCount: Math.max(0, Math.round(Number(data.participantsCount) || 0)),
            joined: Boolean(data.joined),
            lastWinnerUsername:
              typeof data.lastWinnerUsername === 'string' ? data.lastWinnerUsername : null,
            lastPotGems: Math.max(0, Math.round(Number(data.lastPotGems) || 0)),
          });
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    loadServerChat();
    loadRainStatus();
    const chatTimer = window.setInterval(loadServerChat, 5000);
    const rainTimer = window.setInterval(loadRainStatus, 15000);
    return () => {
      active = false;
      window.clearInterval(chatTimer);
      window.clearInterval(rainTimer);
    };
  }, [fbUser?.uid, discordSession?.connected, robloxSession?.connected]);

  const combinedChatMessages = useMemo(() => {
    const mergedMap = new Map<string, ChatMessage>();
    for (const msg of [...chatMessages, ...serverChatMessages]) {
      mergedMap.set(msg.id, msg);
    }
    const lbMap = new Map(leaderboard.map((entry) => [entry.uid, entry]));
    return Array.from(mergedMap.values())
      .map((msg) => {
        const wagered =
          user?.uid === msg.uid
            ? user.totalWagered
            : lbMap.get(msg.uid)?.totalWagered || 0;
        const lvl = computeLevelProgress(wagered).level;
        return {
          ...msg,
          level: Math.max(1, msg.level || lvl),
        };
      })
      .slice(-60);
  }, [chatMessages, serverChatMessages, leaderboard, user?.uid, user?.totalWagered]);

  // Subscribe to signed-in user's profile, trades, transactions, and leaderboard
  useEffect(() => {
    if (!fbUser) return;

    const unsubUser = onSnapshot(
      doc(db, 'users', fbUser.uid),
      (snap) => {
        if (!snap.exists()) return;
        setUser(mapUserDocToProfile(snap.id, snap.data() as Record<string, unknown>, 'google'));
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${fbUser.uid}`)
    );

    const myTradesQ = query(
      collection(db, 'trades'),
      where('uid', '==', fbUser.uid),
      limit(25)
    );
    const unsubMyTrades = onSnapshot(
      myTradesQ,
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              uid: String(d.uid),
              robloxId: Number(d.robloxId || 0),
              robloxUsername: String(d.robloxUsername || ''),
              type: d.type,
              note: typeof d.note === 'string' ? d.note : undefined,
              items: Array.isArray(d.items) ? d.items : [],
              gemAmount: Number(d.gemAmount || 0),
              status: d.status,
              handledBy: typeof d.handledBy === 'string' ? d.handledBy : undefined,
              handledVia: (d.handledVia === 'discord' ? 'discord' : d.handledVia === 'onsite' ? 'onsite' : undefined) as 'discord' | 'onsite' | undefined,
              discordId: typeof d.discordId === 'string' ? d.discordId : undefined,
              discordUsername: typeof d.discordUsername === 'string' ? d.discordUsername : undefined,
              ticketChannelId: typeof d.ticketChannelId === 'string' ? d.ticketChannelId : undefined,
              ticketUrl: typeof d.ticketUrl === 'string' ? d.ticketUrl : undefined,
              createdAtText: formatTimestamp(d.createdAt),
              _ms: toMillis(d.createdAt),
            };
          })
          .sort((a, b) => b._ms - a._ms)
          .map(({ _ms, ...rest }) => rest);
        setUserTrades(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'trades')
    );

    const myTxQ = query(
      collection(db, 'transactions'),
      where('uid', '==', fbUser.uid),
      limit(30)
    );
    const unsubTx = onSnapshot(
      myTxQ,
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              uid: String(d.uid),
              type: d.type,
              description: String(d.description || ''),
              amount: Number(d.amount || 0),
              status: d.status || 'Confirmed',
              timestamp: formatTimestamp(d.createdAt),
              _ms: toMillis(d.createdAt),
            };
          })
          .sort((a, b) => b._ms - a._ms)
          .map(({ _ms, ...rest }) => rest);
        setTransactions(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'transactions')
    );

    const lbQuery = query(collection(db, 'leaderboard'), orderBy('totalWagered', 'desc'), limit(20));
    const unsubLb = onSnapshot(
      lbQuery,
      (snap) => {
        const rows: LeaderboardEntry[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            uid: docSnap.id,
            robloxId: Number(d.robloxId || 0),
            username: String(d.username || 'Player'),
            avatarUrl: typeof d.avatarUrl === 'string' ? d.avatarUrl : undefined,
            level: 0,
            totalWagered: Math.max(0, Math.round(Number(d.totalWagered) || 0)),
          };
        });
        setLeaderboard(rows);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'leaderboard')
    );

    return () => {
      unsubUser();
      unsubMyTrades();
      unsubTx();
      unsubLb();
    };
  }, [fbUser]);

  // Owner & Staff real-time Firestore subscriptions for allTrades, allUsers, and Owner Tax Inventory
  const canSubscribeTrades = useMemo(
    () => isOwner || hasStaffCapability(user, 'canManageTrades', fbUser?.email),
    [isOwner, user, fbUser?.email]
  );

  useEffect(() => {
    if (!fbUser || !canAccessPanel) return;

    let unsubAllTrades: (() => void) | undefined;
    if (canSubscribeTrades) {
      const allTradesQ = query(collection(db, 'trades'), orderBy('createdAt', 'desc'), limit(50));
      unsubAllTrades = onSnapshot(
        allTradesQ,
        (snap) => {
          const list: TradeRequest[] = snap.docs.map((docSnap) => {
            const d = docSnap.data();
            return {
              id: docSnap.id,
              uid: String(d.uid),
              robloxId: Number(d.robloxId || 0),
              robloxUsername: String(d.robloxUsername || ''),
              type: d.type,
              note: typeof d.note === 'string' ? d.note : undefined,
              items: Array.isArray(d.items) ? d.items : [],
              gemAmount: Number(d.gemAmount || 0),
              status: d.status,
              handledBy: typeof d.handledBy === 'string' ? d.handledBy : undefined,
              handledVia: (d.handledVia === 'discord' ? 'discord' : d.handledVia === 'onsite' ? 'onsite' : undefined) as 'discord' | 'onsite' | undefined,
              discordId: typeof d.discordId === 'string' ? d.discordId : undefined,
              discordUsername: typeof d.discordUsername === 'string' ? d.discordUsername : undefined,
              ticketChannelId: typeof d.ticketChannelId === 'string' ? d.ticketChannelId : undefined,
              ticketUrl: typeof d.ticketUrl === 'string' ? d.ticketUrl : undefined,
              createdAtText: formatTimestamp(d.createdAt),
            };
          });
          setAllTrades(list);
        },
        (err) => {
          if (!isPermissionDeniedError(err)) {
            handleFirestoreError(err, OperationType.LIST, 'trades/all');
          }
        }
      );
    }

    const allUsersQ = query(collection(db, 'users'), limit(100));
    const unsubAllUsers = onSnapshot(
      allUsersQ,
      (snap) => {
        const list: UserProfile[] = snap.docs.map((docSnap) =>
          mapUserDocToProfile(docSnap.id, docSnap.data() as Record<string, unknown>, 'google')
        );
        setAllUsers(list);
      },
      (err) => {
        if (!isPermissionDeniedError(err)) {
          handleFirestoreError(err, OperationType.LIST, 'users/all');
        }
      }
    );

    let unsubTaxTreasury: (() => void) | undefined;
    let unsubTaxDrops: (() => void) | undefined;
    if (isOwner) {
      unsubTaxTreasury = onSnapshot(
        doc(db, 'taxTreasury', 'main'),
        (snap) => {
          if (!snap.exists()) {
            setTaxTreasury(DEFAULT_TAX_TREASURY);
            return;
          }
          const d = snap.data();
          setTaxTreasury({
            gems: Math.max(0, Math.round(Number(d.gems) || 0)),
            pets: Array.isArray(d.pets) ? d.pets : [],
            totalTaxGemsCollected: Math.max(0, Math.round(Number(d.totalTaxGemsCollected) || 0)),
            totalTaxPetsCollected: Math.max(0, Math.round(Number(d.totalTaxPetsCollected) || 0)),
            giveawaysCount: Math.max(0, Math.round(Number(d.giveawaysCount) || 0)),
            eventsCreated: Math.max(0, Math.round(Number(d.eventsCreated) || 0)),
            history: Array.isArray(d.history) ? d.history : [],
          });
        },
        (err) => handleFirestoreError(err, OperationType.GET, 'taxTreasury/main')
      );

      const unclaimedTaxQ = query(
        collection(db, 'taxDrops'),
        where('claimed', '==', false),
        limit(100)
      );
      unsubTaxDrops = onSnapshot(
        unclaimedTaxQ,
        (snap) => {
          setUnclaimedTaxDropIds(snap.docs.map((d) => d.id));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'taxDrops')
      );
    }

    return () => {
      unsubAllTrades?.();
      unsubAllUsers();
      unsubTaxTreasury?.();
      unsubTaxDrops?.();
    };
  }, [fbUser, canAccessPanel, canSubscribeTrades, isOwner]);

  // Auto-reconcile unclaimed 5% PvP tax drops into the Owner-only Tax Inventory
  useEffect(() => {
    if (!fbUser || !isOwner || unclaimedTaxDropIds.length === 0) return;

    for (const dropId of unclaimedTaxDropIds) {
      if (claimedTaxDropIdsRef.current.has(dropId)) continue;
      claimedTaxDropIdsRef.current.add(dropId);

      (async () => {
        try {
          await runTransaction(db, async (tx) => {
            const dropRef = doc(db, 'taxDrops', dropId);
            const treasuryRef = doc(db, 'taxTreasury', 'main');
            const [dropSnap, treasurySnap] = await Promise.all([
              tx.get(dropRef),
              tx.get(treasuryRef),
            ]);
            if (!dropSnap.exists()) return;
            const dd = dropSnap.data();
            if (dd.claimed) return;

            const td = treasurySnap.exists() ? treasurySnap.data() : {};
            const curGems = Math.max(0, Math.round(Number(td.gems) || 0));
            const curPets: PetItem[] = Array.isArray(td.pets) ? td.pets : [];
            const curTotalGems = Math.max(0, Math.round(Number(td.totalTaxGemsCollected) || 0));
            const curTotalPets = Math.max(0, Math.round(Number(td.totalTaxPetsCollected) || 0));

            const addGems = Math.max(0, Math.round(Number(dd.taxGems) || 0));
            const rawPets: PetItem[] = Array.isArray(dd.taxPets) ? dd.taxPets : [];
            const addPets = rawPets.map((p, idx) =>
              sanitizePetForFirestore({
                ...p,
                id: `${p.id}-inv-${Date.now()}-${idx}`,
              })
            );

            const curHist: TaxTreasuryHistoryItem[] = Array.isArray(td.history) ? td.history : [];
            const matchTypeLabel = String(dd.matchType || 'pvp').toUpperCase();
            const collectEntry: TaxTreasuryHistoryItem = {
              id: dropId,
              action: 'collect',
              summary: `5% ${matchTypeLabel} Tax (+${formatGems(addGems)} Gems, ${addPets.length} pet(s))`,
              gemsDelta: addGems,
              petsCount: addPets.length,
              createdAtMs: Date.now(),
            };

            tx.set(treasuryRef, {
              id: 'main',
              gems: curGems + addGems,
              pets: [...addPets, ...curPets].slice(0, 100),
              totalTaxGemsCollected: curTotalGems + addGems,
              totalTaxPetsCollected: curTotalPets + addPets.length,
              giveawaysCount: Math.max(0, Math.round(Number(td.giveawaysCount) || 0)),
              eventsCreated: Math.max(0, Math.round(Number(td.eventsCreated) || 0)),
              history: [collectEntry, ...curHist.filter((h) => h.id !== dropId)].slice(0, 20),
              updatedAt: serverTimestamp(),
            });

            tx.update(dropRef, { claimed: true });
          });
        } catch (err) {
          claimedTaxDropIdsRef.current.delete(dropId);
          console.error('Tax drop reconciliation error:', err);
        }
      })();
    }
  }, [unclaimedTaxDropIds, fbUser, isOwner]);

  // Keep Firebase profile synced with Discord OAuth & Roblox Bio sessions, merging pre-existing progress safely
  useEffect(() => {
    if (!fbUser || !user) return;

    const hasDiscord = Boolean(discordSession?.connected && discordSession.discordUser);
    const hasRobloxSession = Boolean(robloxSession?.connected && robloxSession.robloxUser);
    const hasLinkedRoblox = user.robloxId > 0;
    if (!hasDiscord && !hasRobloxSession && !hasLinkedRoblox) return;

    let cancelled = false;
    (async () => {
      try {
        // 1. Check if Discord or Roblox session holds unmerged progress from before Google Sign-In
        const candidates = [
          hasDiscord ? discordSession?.profile : null,
          hasRobloxSession ? robloxSession?.profile : null,
        ].filter(Boolean);

        for (const candidate of candidates) {
          const merged = computeMergedFirestorePatch(fbUser.uid, user, candidate);
          if (merged && !cancelled) {
            await updateDoc(doc(db, 'users', fbUser.uid), {
              ...merged.patch,
              updatedAt: serverTimestamp(),
            });
            if (merged.mergedBalances || merged.patch.robloxId) {
              await setDoc(
                doc(db, 'leaderboard', fbUser.uid),
                {
                  uid: fbUser.uid,
                  robloxId: Number(merged.patch.robloxId ?? user.robloxId ?? 0),
                  username: String(
                    merged.patch.robloxUsername ?? user.robloxUsername ?? user.username ?? 'Player'
                  ).slice(0, 32),
                  avatarUrl: String(merged.patch.avatarUrl ?? user.avatarUrl ?? '').slice(0, 512),
                  level: 0,
                  totalWagered: Math.round(
                    Number(merged.patch.totalWagered ?? user.totalWagered ?? 0)
                  ),
                  updatedAt: serverTimestamp(),
                },
                { merge: true }
              ).catch(() => {});
            }
          }
        }

        const idToken = await fbUser.getIdToken();
        if (cancelled) return;

        if (hasDiscord && discordSession?.discordUser) {
          const dUser = discordSession.discordUser;
          const joined =
            discordSession.guildJoinStatus === 'joined' ||
            discordSession.guildJoinStatus === 'already_member' ||
            Boolean(discordSession.profile?.guildJoined);

          if (user.discordId !== dUser.id || user.discordUsername !== dUser.username) {
            updateDoc(doc(db, 'users', fbUser.uid), {
              discordId: dUser.id,
              discordUsername: dUser.username,
              discordAvatarUrl: dUser.avatarUrl,
              discordGuildJoined: joined,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }

          await fetch('/api/discord/sync-profile', {
            method: 'POST',
            credentials: 'include',
            headers: buildDiscordHeaders({
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            }),
            body: JSON.stringify({
              mergedIntoFirebaseUid: fbUser.uid,
              robloxId: user.robloxId,
              robloxUsername: user.robloxUsername,
              displayName: user.displayName,
              avatarUrl: user.avatarUrl,
              gems: user.gems,
              inventory: user.inventory,
              totalWagered: user.totalWagered,
              netProfit: user.netProfit,
              biggestWin: user.biggestWin,
              played: user.played,
              won: user.won,
              lost: user.lost,
              isVerified: user.isVerified,
              verificationMethod: user.verificationMethod,
              forceOverwrite: true,
            }),
          });
        }

        const syncRobloxId =
          user.robloxId > 0 ? user.robloxId : robloxSession?.robloxUser?.id || 0;
        if (syncRobloxId > 0) {
          await fetch('/api/roblox/sync-profile', {
            method: 'POST',
            credentials: 'include',
            headers: buildRobloxHeaders(
              buildDiscordHeaders({
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              })
            ),
            body: JSON.stringify({
              mergedIntoFirebaseUid: fbUser.uid,
              robloxId: syncRobloxId,
              robloxUsername: user.robloxUsername,
              displayName: user.displayName,
              avatarUrl: user.avatarUrl,
              discordId: user.discordId,
              discordUsername: user.discordUsername,
              discordAvatarUrl: user.discordAvatarUrl,
              gems: user.gems,
              inventory: user.inventory,
              totalWagered: user.totalWagered,
              netProfit: user.netProfit,
              biggestWin: user.biggestWin,
              played: user.played,
              won: user.won,
              lost: user.lost,
              isVerified: user.isVerified,
              verificationMethod: user.verificationMethod,
              forceOverwrite: true,
            }),
          });
        }
      } catch {
        // Ignore transient sync errors
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    fbUser,
    user?.uid,
    user?.robloxId,
    user?.robloxUsername,
    user?.gems,
    user?.inventory.length,
    user?.totalWagered,
    user?.played,
    user?.discordId,
    discordSession?.connected,
    discordSession?.discordUser?.id,
    robloxSession?.connected,
    robloxSession?.robloxUser?.id,
  ]);

  // Sync signed-in Firebase user into server unified user directory + mirror Firestore user list for Owner
  useEffect(() => {
    if (!fbUser || !user) return;
    let cancelled = false;
    (async () => {
      try {
        const idToken = await fbUser.getIdToken();
        if (cancelled) return;
        await fetch('/api/owner/users/sync', {
          method: 'POST',
          credentials: 'include',
          headers: buildRobloxHeaders(
            buildDiscordHeaders({
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            })
          ),
          body: JSON.stringify({
            user: {
              ...user,
              email: fbUser.email || undefined,
              authProvider: 'google',
            },
          }),
        }).catch(() => {});
      } catch {
        // Ignore transient sync failures
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    fbUser,
    user?.uid,
    user?.gems,
    user?.inventory.length,
    user?.robloxId,
    user?.discordId,
    user?.role,
    user?.isMuted,
    user?.isBanned,
  ]);

  useEffect(() => {
    if (!fbUser || !canAccessPanel || allUsers.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
        if (cancelled) return;
        const res = await fetch('/api/owner/users/sync', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ users: allUsers }),
        }).catch(() => null);
        if (res?.ok && !cancelled) {
          const d = await res.json().catch(() => null);
          if (Array.isArray(d?.users)) {
            setServerDirectoryUsers(
              d.users.map((u: Record<string, unknown>) =>
                mapUserDocToProfile(String(u.uid || ''), u, 'discord')
              )
            );
          }
        }
      } catch {
        // Ignore transient sync errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fbUser, canAccessPanel, allUsers]);

  // Poll unified Registered Users Directory & Discord tickets for Owner/Staff (Google, Discord, or Roblox verified)
  useEffect(() => {
    if (!user || !canAccessPanel) {
      setServerDirectoryUsers([]);
      return;
    }

    let cancelled = false;
    const fetchDirectoryAndTickets = async () => {
      try {
        const headers = await buildAuthHeaders();
        if (cancelled) return;

        const usersRes = await fetch('/api/owner/users', {
          credentials: 'include',
          headers,
        }).catch(() => null);
        if (usersRes?.ok && !cancelled) {
          const uData = await usersRes.json().catch(() => null);
          if (Array.isArray(uData?.users)) {
            setServerDirectoryUsers(
              uData.users.map((u: Record<string, unknown>) =>
                mapUserDocToProfile(String(u.uid || ''), u, 'discord')
              )
            );
          }
        }

        if (!canSubscribeTrades) return;

        const res = await fetch('/api/discord/admin/tickets', {
          credentials: 'include',
          headers,
        }).catch(() => null);
        if (!res?.ok || cancelled) return;
        const data = await res.json();
        const rawTickets: any[] = Array.isArray(data?.tickets) ? data.tickets : [];

        setDiscordTickets(
          rawTickets.map((t) => ({
            id: String(t.id),
            uid: String(t.firebaseUid || t.uid),
            robloxId: Number(t.robloxId || 0),
            robloxUsername: String(t.robloxUsername || ''),
            type: t.type,
            note: typeof t.note === 'string' ? t.note : undefined,
            items: Array.isArray(t.items) ? t.items : [],
            gemAmount: Math.max(0, Math.round(Number(t.gemAmount) || 0)),
            status: t.status || 'pending',
            handledBy: typeof t.handledBy === 'string' ? t.handledBy : undefined,
            handledVia: t.handledVia === 'discord' ? 'discord' : t.handledVia === 'onsite' ? 'onsite' : undefined,
            discordId: typeof t.discordId === 'string' ? t.discordId : undefined,
            discordUsername: typeof t.discordUsername === 'string' ? t.discordUsername : undefined,
            ticketChannelId: typeof t.ticketChannelId === 'string' ? t.ticketChannelId : undefined,
            ticketUrl: typeof t.ticketUrl === 'string' ? t.ticketUrl : undefined,
            createdAtText: t.createdAtMs
              ? new Date(Number(t.createdAtMs)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : 'Just now',
          }))
        );

        if (fbUser && canSubscribeTrades) {
          const idToken = await fbUser.getIdToken();
          for (const t of rawTickets) {
            if (
              (t.status !== 'completed' && t.status !== 'declined') ||
              t.settledInFirebase ||
              !t.firebaseUid ||
              settledDiscordTradeIdsRef.current.has(t.id)
            ) {
              continue;
            }

            settledDiscordTradeIdsRef.current.add(t.id);
            const targetUid = String(t.firebaseUid);
            const txId = `tx_${targetUid}_disc_${t.id}`.slice(0, 128);

            try {
              const existingTx = await getDoc(doc(db, 'transactions', txId));
              if (!existingTx.exists()) {
                await runTransaction(db, async (tx) => {
                  const tRef = doc(db, 'trades', t.id);
                  const tSnap = await tx.get(tRef);
                  const uRef = doc(db, 'users', targetUid);
                  const uSnap = await tx.get(uRef);

                  const alreadyDone =
                    tSnap.exists() &&
                    (tSnap.data().status === 'completed' || tSnap.data().status === 'declined');

                  if (!alreadyDone && uSnap.exists()) {
                    const ud = uSnap.data();
                    const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
                    const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];

                    if (t.status === 'completed' && t.type === 'deposit') {
                      const added = (Array.isArray(t.items) ? t.items : []).map((p: any, idx: number) =>
                        sanitizePetForFirestore({
                          ...p,
                          id: `${p.id}-dep-${Date.now()}-${idx}`,
                        })
                      );
                      const totalPetRap = added.reduce((a: number, p: PetItem) => a + p.value, 0);
                      const addedGems = Math.max(0, Math.round(Number(t.gemAmount) || 0));

                      tx.update(uRef, {
                        gems: curGems + addedGems,
                        inventory: [...added, ...curInv].slice(0, 100),
                        updatedAt: serverTimestamp(),
                      });

                      const parts: string[] = [];
                      if (added.length > 0) parts.push(`${added.length} pet(s)`);
                      if (addedGems > 0) parts.push(`${formatGems(addedGems)} Gems`);

                      tx.set(doc(db, 'transactions', txId), {
                        uid: targetUid,
                        type: 'deposit',
                        description: `PS99 Deposit Confirmed in Discord (${parts.join(' + ') || 'Custom'})`,
                        amount: totalPetRap + addedGems,
                        status: 'Confirmed',
                        createdAt: serverTimestamp(),
                      });
                    } else if (t.status === 'declined') {
                      if (t.type === 'withdraw_gems' && t.gemAmount > 0) {
                        tx.update(uRef, {
                          gems: curGems + Math.round(Number(t.gemAmount) || 0),
                          updatedAt: serverTimestamp(),
                        });
                      } else if (t.type === 'withdraw_items' && Array.isArray(t.items) && t.items.length > 0) {
                        tx.update(uRef, {
                          inventory: [...t.items.map(sanitizePetForFirestore), ...curInv].slice(0, 100),
                          updatedAt: serverTimestamp(),
                        });
                      }
                      tx.set(doc(db, 'transactions', txId), {
                        uid: targetUid,
                        type: t.type,
                        description: `Request declined in Discord`,
                        amount: 0,
                        status: 'Confirmed',
                        createdAt: serverTimestamp(),
                      });
                    }
                  }

                  if (tSnap.exists()) {
                    tx.update(tRef, {
                      status: t.status,
                      handledBy: String(t.handledBy || 'Discord Owner').slice(0, 32),
                      handledVia: 'discord',
                      updatedAt: serverTimestamp(),
                    });
                  } else {
                    tx.set(tRef, {
                      uid: targetUid,
                      robloxId: Math.round(Number(t.robloxId) || 0),
                      robloxUsername: String(t.robloxUsername || 'Player').slice(0, 32),
                      type: t.type,
                      note: typeof t.note === 'string' ? t.note.slice(0, 200) : '',
                      items: Array.isArray(t.items) ? t.items.map(sanitizePetForFirestore) : [],
                      gemAmount: Math.max(0, Math.round(Number(t.gemAmount) || 0)),
                      status: t.status,
                      handledBy: String(t.handledBy || 'Discord Owner').slice(0, 32),
                      handledVia: 'discord',
                      discordId: String(t.discordId || ''),
                      discordUsername: String(t.discordUsername || ''),
                      ticketChannelId: String(t.ticketChannelId || ''),
                      ticketUrl: String(t.ticketUrl || ''),
                      createdAt: serverTimestamp(),
                      updatedAt: serverTimestamp(),
                    });
                  }
                });
              }

              await fetch('/api/discord/tickets/mark-settled', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${idToken}`,
                },
                body: JSON.stringify({ tradeId: t.id }),
              });
            } catch (err) {
              console.error('Failed to reconcile Discord ticket into Firestore:', err);
              settledDiscordTradeIdsRef.current.delete(t.id);
            }
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    };

    void fetchDirectoryAndTickets();
    const timer = window.setInterval(() => {
      void fetchDirectoryAndTickets();
    }, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [fbUser, user?.uid, canAccessPanel, canSubscribeTrades, activePage]);

  // Fetch Roblox avatar headshots for visible players
  useEffect(() => {
    const idSet = new Set<number>();
    if (user?.robloxId && user.robloxId > 0) idSet.add(user.robloxId);
    for (const r of rooms) {
      if (r.leftPlayer.userId > 0) idSet.add(r.leftPlayer.userId);
      if (r.rightPlayer && r.rightPlayer.userId > 0) idSet.add(r.rightPlayer.userId);
    }
    for (const c of coinflips) {
      if (c.leftPlayer.userId > 0) idSet.add(c.leftPlayer.userId);
      if (c.rightPlayer && c.rightPlayer.userId > 0) idSet.add(c.rightPlayer.userId);
    }
    for (const j of jackpots) {
      for (const e of j.entries) {
        if (e.userId > 0) idSet.add(e.userId);
      }
    }
    for (const m of chatMessages) {
      if (m.userId > 0) idSet.add(m.userId);
    }
    for (const l of leaderboard) {
      if (l.robloxId > 0) idSet.add(l.robloxId);
    }
    const missing = Array.from(idSet).filter((id) => !avatars[id]);
    if (missing.length === 0) return;

    fetch(`/api/roblox/avatars?userIds=${missing.slice(0, 30).join(',')}`)
      .then((res) => res.json())
      .then((data) => {
        if (data?.avatars) {
          setAvatars((prev) => ({ ...prev, ...data.avatars }));
        }
      })
      .catch(() => {});
  }, [user?.robloxId, rooms, coinflips, jackpots, chatMessages, leaderboard, avatars]);

  const creditOwnerTaxDirect = async (
    taxDropId: string,
    matchLabel: string,
    split: ReturnType<typeof computePvpTaxSplit>
  ) => {
    if (!fbUser || !isOwner || split.taxValue <= 0) return;
    if (claimedTaxDropIdsRef.current.has(taxDropId)) return;
    claimedTaxDropIdsRef.current.add(taxDropId);
    try {
      await runTransaction(db, async (tx) => {
        const treasuryRef = doc(db, 'taxTreasury', 'main');
        const treasurySnap = await tx.get(treasuryRef);
        const td = treasurySnap.exists() ? treasurySnap.data() : {};
        const curHist: TaxTreasuryHistoryItem[] = Array.isArray(td.history) ? td.history : [];
        if (curHist.some((h) => h.id === taxDropId)) return;

        const curGems = Math.max(0, Math.round(Number(td.gems) || 0));
        const curPets: PetItem[] = Array.isArray(td.pets) ? td.pets : [];
        const curTotalGems = Math.max(0, Math.round(Number(td.totalTaxGemsCollected) || 0));
        const curTotalPets = Math.max(0, Math.round(Number(td.totalTaxPetsCollected) || 0));
        const addGems = Math.max(0, Math.round(split.taxGems));
        const addPets = split.taxPets.map((p, idx) =>
          sanitizePetForFirestore({
            ...p,
            id: `${p.id}-tax-${Date.now()}-${idx}`,
          })
        );
        const collectEntry: TaxTreasuryHistoryItem = {
          id: taxDropId,
          action: 'collect',
          summary: `5% ${matchLabel} Tax (+${formatGems(addGems)} Gems, ${addPets.length} pet(s))`,
          gemsDelta: addGems,
          petsCount: addPets.length,
          createdAtMs: Date.now(),
        };

        tx.set(treasuryRef, {
          id: 'main',
          gems: curGems + addGems,
          pets: [...addPets, ...curPets].slice(0, 100),
          totalTaxGemsCollected: curTotalGems + addGems,
          totalTaxPetsCollected: curTotalPets + addPets.length,
          giveawaysCount: Math.max(0, Math.round(Number(td.giveawaysCount) || 0)),
          eventsCreated: Math.max(0, Math.round(Number(td.eventsCreated) || 0)),
          history: [collectEntry, ...curHist].slice(0, 20),
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      claimedTaxDropIdsRef.current.delete(taxDropId);
      console.error('Direct owner tax credit error:', err);
    }
  };

  // Settle completed Dice Duels atomically per user once (5% PvP tax → Owner Tax Inventory)
  useEffect(() => {
    if (!user || !fbUser) return;
    for (const room of rooms) {
      if (room.status !== 'completed') continue;
      const isLeft = room.leftPlayer.uid === user.uid;
      const isRight = room.rightPlayer?.uid === user.uid;
      if (!isLeft && !isRight) continue;
      if (settledRoomIdsRef.current.has(room.id)) continue;

      settledRoomIdsRef.current.add(room.id);
      const txId = `tx_${user.uid}_duel_${room.id}`.slice(0, 128);
      const taxDropId = `tax_duel_${room.id}`.slice(0, 128);

      (async () => {
        try {
          const txRef = doc(db, 'transactions', txId);
          const existingTx = await getDoc(txRef);
          if (existingTx.exists()) return;

          const userWon =
            (isLeft && room.leftScore > room.rightScore) ||
            (isRight && room.rightScore > room.leftScore);
          const oppUid = isLeft ? room.rightPlayer?.uid || '' : room.leftPlayer.uid;
          const myWager = isLeft
            ? room.leftPlayer.wagerValue
            : room.rightPlayer?.wagerValue || 0;
          const oppWager = isLeft
            ? room.rightPlayer?.wagerValue || 0
            : room.leftPlayer.wagerValue;

          const myPets = isLeft ? room.leftPlayer.pets : room.rightPlayer?.pets || [];
          const oppPets = isLeft ? room.rightPlayer?.pets || [] : room.leftPlayer.pets;
          const myGemBet = isLeft
            ? room.leftPlayer.gemAmount ?? (myPets.length === 0 ? myWager : 0)
            : room.rightPlayer?.gemAmount ?? (myPets.length === 0 ? myWager : 0);
          const oppGemBet = isLeft
            ? room.rightPlayer?.gemAmount ?? (oppPets.length === 0 ? oppWager : 0)
            : room.leftPlayer.gemAmount ?? (oppPets.length === 0 ? oppWager : 0);

          const totalGemPot = Math.max(0, Math.round(myGemBet + oppGemBet));
          const allPetPot = [...myPets, ...oppPets];
          const split = computePvpTaxSplit(totalGemPot, allPetPot);
          const netWinAfterTax = Math.max(0, oppWager - split.taxValue);

          await runTransaction(db, async (tx) => {
            const uRef = doc(db, 'users', user.uid);
            const uSnap = await tx.get(uRef);
            if (!uSnap.exists()) return;
            const ud = uSnap.data();

            const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
            const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
            const curWagered = Math.max(0, Math.round(Number(ud.totalWagered) || 0));
            const curNet = Math.round(Number(ud.netProfit) || 0);
            const curBest = Math.max(0, Math.round(Number(ud.biggestWin) || 0));
            const curPlayed = Math.max(0, Math.round(Number(ud.played) || 0));
            const curWon = Math.max(0, Math.round(Number(ud.won) || 0));
            const curLost = Math.max(0, Math.round(Number(ud.lost) || 0));

            let nextGems = curGems;
            let nextInv = [...curInv];
            if (userWon) {
              const wonPets = split.winnerPets.map((p, idx) =>
                sanitizePetForFirestore({
                  ...p,
                  id: `${p.id}-win-${Date.now()}-${idx}`,
                })
              );
              if (wonPets.length > 0) {
                nextInv = [...wonPets, ...nextInv].slice(0, 100);
              }
              nextGems += split.winnerGems;
            }

            const deltaNet = userWon ? netWinAfterTax : -myWager;
            const nextWagered = curWagered + myWager;

            tx.update(uRef, {
              gems: Math.max(0, Math.round(nextGems)),
              inventory: nextInv,
              totalWagered: Math.round(nextWagered),
              netProfit: Math.round(curNet + deltaNet),
              biggestWin: userWon ? Math.max(curBest, netWinAfterTax) : curBest,
              played: curPlayed + 1,
              won: userWon ? curWon + 1 : curWon,
              lost: userWon ? curLost : curLost + 1,
              updatedAt: serverTimestamp(),
            });

            tx.set(txRef, {
              uid: user.uid,
              type: userWon ? 'duel_win' : 'duel_loss',
              description: `Dice Duel ${userWon ? 'Win' : 'Loss'} (${formatGems(myWager)}${
                userWon && split.taxValue > 0 ? ' · 5% Tax' : ''
              })`,
              amount: Math.round(deltaNet),
              status: 'Confirmed',
              createdAt: serverTimestamp(),
            });

            tx.set(doc(db, 'leaderboard', user.uid), {
              uid: user.uid,
              robloxId: Number(ud.robloxId || 0),
              username: String(ud.robloxUsername || user.username),
              avatarUrl: String(ud.avatarUrl || ''),
              level: 0,
              totalWagered: Math.round(nextWagered),
              updatedAt: serverTimestamp(),
            });
          });

          if (split.taxValue > 0) {
            if (userWon) {
              try {
                await setDoc(doc(db, 'taxDrops', taxDropId), {
                  id: taxDropId,
                  matchType: 'duel',
                  matchId: room.id,
                  reportedByUid: user.uid,
                  winnerUid: user.uid,
                  winnerUsername: user.username.slice(0, 32),
                  potValue: Math.round(split.totalPotValue),
                  taxGems: Math.round(split.taxGems),
                  taxPets: split.taxPets.map((p, idx) =>
                    sanitizePetForFirestore({
                      ...p,
                      id: `${p.id}-tax-${Date.now()}-${idx}`,
                    })
                  ),
                  claimed: false,
                  createdAt: serverTimestamp(),
                });
              } catch (taxErr) {
                console.error('Failed to write duel tax drop:', taxErr);
                if (isOwner) await creditOwnerTaxDirect(taxDropId, 'DUEL', split);
              }
            } else if (isOwner && isBotUid(oppUid)) {
              await creditOwnerTaxDirect(taxDropId, 'BOT DUEL', split);
            }
          }
        } catch (err) {
          console.error('Duel settlement error:', err);
        }
      })();
    }
  }, [rooms, user, fbUser, isOwner]);

  // Settle completed PvP Coinflips atomically per user once (5% PvP tax → Owner Tax Inventory)
  useEffect(() => {
    if (!user || !fbUser) return;
    for (const flip of coinflips) {
      if (flip.status !== 'completed' || !flip.rightPlayer) continue;
      const isLeft = flip.leftPlayer.uid === user.uid;
      const isRight = flip.rightPlayer.uid === user.uid;
      if (!isLeft && !isRight) continue;
      if (settledCoinflipIdsRef.current.has(flip.id)) continue;

      settledCoinflipIdsRef.current.add(flip.id);
      const txId = `tx_${user.uid}_cf_${flip.id}`.slice(0, 128);
      const taxDropId = `tax_cf_${flip.id}`.slice(0, 128);

      (async () => {
        try {
          const txRef = doc(db, 'transactions', txId);
          const existingTx = await getDoc(txRef);
          if (existingTx.exists()) return;

          const userWon = flip.winnerUid === user.uid;
          const myWager = isLeft ? flip.leftPlayer.wagerValue : flip.rightPlayer!.wagerValue;
          const oppWager = isLeft ? flip.rightPlayer!.wagerValue : flip.leftPlayer.wagerValue;
          const totalGemPot =
            Math.round(flip.leftPlayer.gemAmount || 0) +
            Math.round(flip.rightPlayer!.gemAmount || 0);
          const allPetPot = [...flip.leftPlayer.pets, ...flip.rightPlayer!.pets];
          const split = computePvpTaxSplit(totalGemPot, allPetPot);
          const netWinAfterTax = Math.max(0, oppWager - split.taxValue);

          await runTransaction(db, async (tx) => {
            const uRef = doc(db, 'users', user.uid);
            const uSnap = await tx.get(uRef);
            if (!uSnap.exists()) return;
            const ud = uSnap.data();

            const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
            const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
            const curWagered = Math.max(0, Math.round(Number(ud.totalWagered) || 0));
            const curNet = Math.round(Number(ud.netProfit) || 0);
            const curBest = Math.max(0, Math.round(Number(ud.biggestWin) || 0));
            const curPlayed = Math.max(0, Math.round(Number(ud.played) || 0));
            const curWon = Math.max(0, Math.round(Number(ud.won) || 0));
            const curLost = Math.max(0, Math.round(Number(ud.lost) || 0));

            let nextGems = curGems;
            let nextInv = [...curInv];
            if (userWon) {
              const wonPets = split.winnerPets.map((p, idx) =>
                sanitizePetForFirestore({
                  ...p,
                  id: `${p.id}-cf-${Date.now()}-${idx}`,
                })
              );
              if (wonPets.length > 0) {
                nextInv = [...wonPets, ...nextInv].slice(0, 100);
              }
              nextGems += split.winnerGems;
            }

            const deltaNet = userWon ? netWinAfterTax : -myWager;
            const nextWagered = curWagered + myWager;

            tx.update(uRef, {
              gems: Math.max(0, Math.round(nextGems)),
              inventory: nextInv,
              totalWagered: Math.round(nextWagered),
              netProfit: Math.round(curNet + deltaNet),
              biggestWin: userWon ? Math.max(curBest, netWinAfterTax) : curBest,
              played: curPlayed + 1,
              won: userWon ? curWon + 1 : curWon,
              lost: userWon ? curLost : curLost + 1,
              updatedAt: serverTimestamp(),
            });

            tx.set(txRef, {
              uid: user.uid,
              type: userWon ? 'coinflip_win' : 'coinflip_loss',
              description: `Coinflip ${userWon ? 'Win' : 'Loss'} (${flip.winnerSide}${
                userWon && split.taxValue > 0 ? ' · 5% Tax' : ''
              })`,
              amount: Math.round(deltaNet),
              status: 'Confirmed',
              createdAt: serverTimestamp(),
            });

            tx.set(doc(db, 'leaderboard', user.uid), {
              uid: user.uid,
              robloxId: Number(ud.robloxId || 0),
              username: String(ud.robloxUsername || user.username),
              avatarUrl: String(ud.avatarUrl || ''),
              level: 0,
              totalWagered: Math.round(nextWagered),
              updatedAt: serverTimestamp(),
            });
          });

          const oppUid = isLeft ? flip.rightPlayer!.uid : flip.leftPlayer.uid;
          if (split.taxValue > 0) {
            if (userWon) {
              try {
                await setDoc(doc(db, 'taxDrops', taxDropId), {
                  id: taxDropId,
                  matchType: 'coinflip',
                  matchId: flip.id,
                  reportedByUid: user.uid,
                  winnerUid: user.uid,
                  winnerUsername: user.username.slice(0, 32),
                  potValue: Math.round(split.totalPotValue),
                  taxGems: Math.round(split.taxGems),
                  taxPets: split.taxPets.map((p, idx) =>
                    sanitizePetForFirestore({
                      ...p,
                      id: `${p.id}-tax-${Date.now()}-${idx}`,
                    })
                  ),
                  claimed: false,
                  createdAt: serverTimestamp(),
                });
              } catch (taxErr) {
                console.error('Failed to write coinflip tax drop:', taxErr);
                if (isOwner) await creditOwnerTaxDirect(taxDropId, 'COINFLIP', split);
              }
            } else if (isOwner && isBotUid(oppUid)) {
              await creditOwnerTaxDirect(taxDropId, 'BOT COINFLIP', split);
            }
          }
        } catch (err) {
          console.error('Coinflip settlement error:', err);
        }
      })();
    }
  }, [coinflips, user, fbUser, isOwner]);

  // Settle completed Jackpot rounds atomically per participant once (5% PvP tax → Owner Tax Inventory)
  useEffect(() => {
    if (!user || !fbUser) return;
    for (const jp of jackpots) {
      if (jp.status !== 'completed') continue;
      const myEntries = jp.entries.filter((e) => e.uid === user.uid);
      if (myEntries.length === 0) continue;
      if (settledJackpotIdsRef.current.has(jp.id)) continue;

      settledJackpotIdsRef.current.add(jp.id);
      const txId = `tx_${user.uid}_jp_${jp.id}`.slice(0, 128);
      const taxDropId = `tax_jp_${jp.id}`.slice(0, 128);

      (async () => {
        try {
          const txRef = doc(db, 'transactions', txId);
          const existingTx = await getDoc(txRef);
          if (existingTx.exists()) return;

          const myWager = myEntries.reduce((acc, e) => acc + e.wagerValue, 0);
          const userWon = jp.winnerUid === user.uid;
          const allPetPot = jp.entries.flatMap((e) => e.pets || []);
          const totalGemPot = jp.entries.reduce(
            (acc, e) => acc + Math.round(Number(e.gemAmount) || 0),
            0
          );
          const oppValue = Math.max(0, jp.totalValue - myWager);
          const split = computePvpTaxSplit(totalGemPot, allPetPot);
          const netWinAfterTax = Math.max(0, oppValue - split.taxValue);

          await runTransaction(db, async (tx) => {
            const uRef = doc(db, 'users', user.uid);
            const uSnap = await tx.get(uRef);
            if (!uSnap.exists()) return;
            const ud = uSnap.data();

            const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
            const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
            const curWagered = Math.max(0, Math.round(Number(ud.totalWagered) || 0));
            const curNet = Math.round(Number(ud.netProfit) || 0);
            const curBest = Math.max(0, Math.round(Number(ud.biggestWin) || 0));
            const curPlayed = Math.max(0, Math.round(Number(ud.played) || 0));
            const curWon = Math.max(0, Math.round(Number(ud.won) || 0));
            const curLost = Math.max(0, Math.round(Number(ud.lost) || 0));

            let nextGems = curGems;
            let nextInv = [...curInv];
            if (userWon) {
              const wonPets = split.winnerPets.map((p, idx) =>
                sanitizePetForFirestore({
                  ...p,
                  id: `${p.id}-jp-${Date.now()}-${idx}`,
                })
              );
              if (wonPets.length > 0) {
                nextInv = [...wonPets, ...nextInv].slice(0, 100);
              }
              nextGems += split.winnerGems;
            }

            const deltaNet = userWon ? netWinAfterTax : -myWager;
            const nextWagered = curWagered + myWager;

            tx.update(uRef, {
              gems: Math.max(0, Math.round(nextGems)),
              inventory: nextInv,
              totalWagered: Math.round(nextWagered),
              netProfit: Math.round(curNet + deltaNet),
              biggestWin: userWon ? Math.max(curBest, netWinAfterTax) : curBest,
              played: curPlayed + 1,
              won: userWon ? curWon + 1 : curWon,
              lost: userWon ? curLost : curLost + 1,
              updatedAt: serverTimestamp(),
            });

            tx.set(txRef, {
              uid: user.uid,
              type: userWon ? 'jackpot_win' : 'jackpot_loss',
              description: `Jackpot Vault ${userWon ? 'Win' : 'Entry'} (${formatGems(jp.totalValue)} Pot${
                userWon && split.taxValue > 0 ? ' · 5% Tax' : ''
              })`,
              amount: Math.round(deltaNet),
              status: 'Confirmed',
              createdAt: serverTimestamp(),
            });

            tx.set(doc(db, 'leaderboard', user.uid), {
              uid: user.uid,
              robloxId: Number(ud.robloxId || 0),
              username: String(ud.robloxUsername || user.username),
              avatarUrl: String(ud.avatarUrl || ''),
              level: 0,
              totalWagered: Math.round(nextWagered),
              updatedAt: serverTimestamp(),
            });
          });

          if (split.taxValue > 0) {
            if (userWon) {
              try {
                await setDoc(doc(db, 'taxDrops', taxDropId), {
                  id: taxDropId,
                  matchType: 'jackpot',
                  matchId: jp.id,
                  reportedByUid: user.uid,
                  winnerUid: user.uid,
                  winnerUsername: user.username.slice(0, 32),
                  potValue: Math.round(split.totalPotValue),
                  taxGems: Math.round(split.taxGems),
                  taxPets: split.taxPets.map((p, idx) =>
                    sanitizePetForFirestore({
                      ...p,
                      id: `${p.id}-tax-${Date.now()}-${idx}`,
                    })
                  ),
                  claimed: false,
                  createdAt: serverTimestamp(),
                });
              } catch (taxErr) {
                console.error('Failed to write jackpot tax drop:', taxErr);
                if (isOwner) await creditOwnerTaxDirect(taxDropId, 'JACKPOT', split);
              }
            } else if (isOwner && jp.winnerUid && isBotUid(jp.winnerUid)) {
              await creditOwnerTaxDirect(taxDropId, 'BOT JACKPOT', split);
            }
          }
        } catch (err) {
          console.error('Jackpot settlement error:', err);
        }
      })();
    }
  }, [jackpots, user, fbUser, isOwner]);

  const formatAuthError = (err: unknown, provider: 'Google' | 'Discord'): string => {
    const msg = err instanceof Error ? err.message : String(err || '');
    const lower = msg.toLowerCase();
    if (lower.includes('popup-blocked')) {
      return `${provider} sign-in popup was blocked by your browser. Allow popups for this site and try again.`;
    }
    if (lower.includes('popup-closed-by-user') || lower.includes('cancelled-popup-request')) {
      return `${provider} sign-in popup was closed before completing.`;
    }
    if (lower.includes('unauthorized-domain')) {
      return 'This domain is not yet authorized in Firebase Authentication settings (Authorized domains).';
    }
    if (lower.includes('unauthorized') || lower.includes('invalid_client')) {
      return 'Discord OAuth rejected the credentials or Redirect URI. Copy the exact Callback URL below into Discord Developer Portal.';
    }
    return msg || `Failed to sign in with ${provider}.`;
  };

  const handleGoogleSignIn = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      throw new Error(formatAuthError(err, 'Google'));
    }
  };

  const handleRobloxBioSignIn = async (status: RobloxSessionPayload) => {
    setRobloxSession(status);
    if (!status.connected || !status.robloxUser) return;
    if (!fbUser && !discordSession?.connected) {
      applyRobloxSessionAsUser(status);
    }
    playSuccessChime();
    triggerCelebration();
    notify(
      'Roblox Bio Verified',
      `Signed in as @${status.robloxUser.username} · Saved progress loaded.`
    );
  };

  const applyConnectedDiscordPayload = async (status: DiscordSessionPayload) => {
    setDiscordSession(status);
    if (!status.connected || !status.discordUser) return;

    const dUser = status.discordUser;
    const joined =
      status.guildJoinStatus === 'joined' ||
      status.guildJoinStatus === 'already_member' ||
      Boolean(status.profile?.guildJoined);

    if (fbUser) {
      try {
        await updateDoc(doc(db, 'users', fbUser.uid), {
          discordId: dUser.id,
          discordUsername: dUser.username,
          discordAvatarUrl: dUser.avatarUrl,
          discordGuildJoined: joined,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn('Non-fatal Firestore Discord profile sync warning:', err);
      }
    } else {
      applyDiscordSessionAsUser(status);
    }

    const joinNote =
      status.guildJoinStatus === 'joined'
        ? 'Added to our Discord server!'
        : status.guildJoinStatus === 'already_member'
          ? 'Already in our Discord server!'
          : 'Discord verified!';
    playSuccessChime();
    triggerCelebration();
    notify('Discord Linked', `@${dUser.username} · ${joinNote}`);
  };

  const handleDiscordSignIn = async () => {
    const status = await startDiscordOAuthPopup();
    await applyConnectedDiscordPayload(status);
  };

  const handleRetryDiscordJoin = async () => {
    const status = await retryDiscordGuildJoin();
    setDiscordSession((prev) => ({ ...(prev || {}), ...status }));
    const joined =
      status.guildJoinStatus === 'joined' ||
      status.guildJoinStatus === 'already_member' ||
      Boolean(status.profile?.guildJoined);

    if (fbUser && status.discordUser) {
      try {
        await updateDoc(doc(db, 'users', fbUser.uid), {
          discordGuildJoined: joined,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn('Non-fatal Firestore Discord guild retry sync warning:', err);
      }
    } else if (!fbUser && status.connected) {
      applyDiscordSessionAsUser(status);
    }

    if (joined) {
      playSuccessChime();
      triggerCelebration();
      notify('Discord Joined', 'You were added to our community Discord server.');
    } else if (status.guildJoinError) {
      throw new Error(status.guildJoinError);
    }
  };

  const handleLinkRoblox = async (data: {
    robloxId: number;
    robloxUsername: string;
    displayName: string;
    avatarUrl: string;
    isVerified: boolean;
    verificationMethod: string;
  }) => {
    if (fbUser) {
      try {
        await updateDoc(doc(db, 'users', fbUser.uid), {
          robloxId: Math.round(data.robloxId),
          robloxUsername: data.robloxUsername,
          displayName: data.displayName,
          avatarUrl: data.avatarUrl,
          isVerified: data.isVerified,
          verificationMethod: data.verificationMethod,
          updatedAt: serverTimestamp(),
        });

        await setDoc(doc(db, 'leaderboard', fbUser.uid), {
          uid: fbUser.uid,
          robloxId: Math.round(data.robloxId),
          username: data.robloxUsername,
          avatarUrl: data.avatarUrl,
          level: 0,
          totalWagered: user?.totalWagered || 0,
          updatedAt: serverTimestamp(),
        });
        playSuccessChime();
        triggerCelebration();
        notify('Roblox Linked', `@${data.robloxUsername} verified & synced.`);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${fbUser.uid}`);
      }
      return;
    }

    if (discordSession?.connected) {
      const res = await fetch('/api/discord/link-roblox', {
        method: 'POST',
        credentials: 'include',
        headers: buildDiscordHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to link Roblox account.');
      }
      const latest = await fetchDiscordAuthStatus();
      setDiscordSession(latest);
      applyDiscordSessionAsUser(latest);
      playSuccessChime();
      triggerCelebration();
      notify('Roblox Linked', `@${data.robloxUsername} linked to your Discord profile.`);
      return;
    }

    if (robloxSession?.connected) {
      const latest = await fetchRobloxAuthStatus().catch(() => null);
      if (latest?.connected) {
        setRobloxSession(latest);
        applyRobloxSessionAsUser(latest);
      }
      playSuccessChime();
      notify('Roblox Verified', `@${data.robloxUsername} confirmed on your session.`);
    }
  };

  const syncServerUserUpdate = (updatedRaw: unknown) => {
    if (!updatedRaw || typeof updatedRaw !== 'object') return;
    const mapped = mapUserDocToProfile(
      String((updatedRaw as Record<string, unknown>).uid || ''),
      updatedRaw as Record<string, unknown>,
      'discord'
    );
    if (!mapped.uid) return;
    setServerDirectoryUsers((prev) => {
      const idx = prev.findIndex((u) => u.uid === mapped.uid);
      if (idx === -1) return [mapped, ...prev];
      const next = [...prev];
      next[idx] = mapped;
      return next;
    });
    if (user && mapped.uid === user.uid) {
      setUser(mapped);
    }
  };

  const isFirestoreTargetUid = (targetUid: string) =>
    Boolean(fbUser) && !targetUid.startsWith('discord_') && !targetUid.startsWith('roblox_');

  const handleAdjustUserGemsByOwner = async (
    targetUid: string,
    delta: number,
    reason: string
  ) => {
    if (!hasStaffCapability(user, 'canManageInventory', fbUser?.email)) return;
    const roundedDelta = Math.round(delta);
    try {
      if (isFirestoreTargetUid(targetUid)) {
        await runTransaction(db, async (tx) => {
          const uRef = doc(db, 'users', targetUid);
          const uSnap = await tx.get(uRef);
          if (!uSnap.exists()) return;
          const curGems = Math.max(0, Math.round(Number(uSnap.data().gems) || 0));
          tx.update(uRef, {
            gems: Math.max(0, curGems + roundedDelta),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(collection(db, 'transactions')), {
            uid: targetUid,
            type: 'owner_grant',
            description: reason,
            amount: roundedDelta,
            status: 'Confirmed',
            createdAt: serverTimestamp(),
          });
        });
      }

      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`/api/owner/users/${encodeURIComponent(targetUid)}/gems`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ delta: roundedDelta }),
      }).catch(() => null);
      if (res?.ok) {
        const d = await res.json().catch(() => null);
        if (d?.user) syncServerUserUpdate(d.user);
      }

      notify('Staff Economy', `Adjusted Gems by ${formatGems(roundedDelta, true)}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${targetUid}`);
    }
  };

  const handleSpawnPetForUser = async (targetUid: string, pet: PetItem) => {
    if (!hasStaffCapability(user, 'canManageInventory', fbUser?.email)) return;
    const uniquePet = sanitizePetForFirestore({
      ...pet,
      id: `${pet.id}-spawn-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    });
    try {
      if (isFirestoreTargetUid(targetUid)) {
        await runTransaction(db, async (tx) => {
          const uRef = doc(db, 'users', targetUid);
          const uSnap = await tx.get(uRef);
          if (!uSnap.exists()) return;
          const curInv: PetItem[] = Array.isArray(uSnap.data().inventory)
            ? uSnap.data().inventory
            : [];
          tx.update(uRef, {
            inventory: [uniquePet, ...curInv].slice(0, 100),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(collection(db, 'transactions')), {
            uid: targetUid,
            type: 'owner_grant',
            description: `Staff Spawned ${uniquePet.name}`,
            amount: uniquePet.value,
            status: 'Confirmed',
            createdAt: serverTimestamp(),
          });
        });
      }

      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`/api/owner/users/${encodeURIComponent(targetUid)}/inventory`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ action: 'add', pet: uniquePet }),
      }).catch(() => null);
      if (res?.ok) {
        const d = await res.json().catch(() => null);
        if (d?.user) syncServerUserUpdate(d.user);
      }

      notify('Pet Added', `${uniquePet.name} (${formatGems(uniquePet.value)} RAP) added.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${targetUid}`);
    }
  };

  const handleRemoveUserPet = async (targetUid: string, petId: string) => {
    if (!hasStaffCapability(user, 'canManageInventory', fbUser?.email)) return;
    try {
      if (isFirestoreTargetUid(targetUid)) {
        await runTransaction(db, async (tx) => {
          const uRef = doc(db, 'users', targetUid);
          const uSnap = await tx.get(uRef);
          if (!uSnap.exists()) return;
          const curInv: PetItem[] = Array.isArray(uSnap.data().inventory)
            ? uSnap.data().inventory
            : [];
          const removed = curInv.find((p) => p.id === petId);
          tx.update(uRef, {
            inventory: curInv.filter((p) => p.id !== petId),
            updatedAt: serverTimestamp(),
          });
          if (removed) {
            tx.set(doc(collection(db, 'transactions')), {
              uid: targetUid,
              type: 'owner_grant',
              description: `Staff Removed ${removed.name}`,
              amount: -Math.abs(removed.value || 0),
              status: 'Confirmed',
              createdAt: serverTimestamp(),
            });
          }
        });
      }

      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`/api/owner/users/${encodeURIComponent(targetUid)}/inventory`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ action: 'remove', petId }),
      }).catch(() => null);
      if (res?.ok) {
        const d = await res.json().catch(() => null);
        if (d?.user) syncServerUserUpdate(d.user);
      }

      notify('Pet Removed', 'Removed selected pet from user inventory.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${targetUid}`);
    }
  };

  const handleUpdateUserRolePermissions = async (
    targetUid: string,
    role: UserRole,
    permissions: UserPermissions
  ) => {
    if (!hasStaffCapability(user, 'canManageRoles', fbUser?.email)) {
      throw new Error('Role management permission required.');
    }
    if (isFirestoreTargetUid(targetUid)) {
      await updateDoc(doc(db, 'users', targetUid), {
        role,
        rank: role,
        permissions,
        updatedAt: serverTimestamp(),
      });
    }
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(`/api/owner/users/${encodeURIComponent(targetUid)}/role`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ role, permissions }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(d?.error || 'Failed to update role.');
    }
    if (d?.user) syncServerUserUpdate(d.user);
    notify('Role Updated', `Updated user role to ${role}.`);
  };

  const handleMuteUser = async (
    targetUid: string,
    muted: boolean,
    durationMinutes: number,
    reason: string
  ) => {
    if (!hasStaffCapability(user, 'canMute', fbUser?.email)) {
      throw new Error('Mute permission required.');
    }
    const mutedUntilMs = muted && durationMinutes > 0 ? Date.now() + durationMinutes * 60_000 : 0;
    const muteReason = muted ? reason || 'Muted by staff' : '';
    if (isFirestoreTargetUid(targetUid)) {
      await updateDoc(doc(db, 'users', targetUid), {
        isMuted: muted,
        mutedUntilMs,
        muteReason,
        updatedAt: serverTimestamp(),
      });
    }
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(`/api/owner/users/${encodeURIComponent(targetUid)}/mute`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ muted, durationMinutes, reason }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(d?.error || 'Failed to update mute status.');
    }
    if (d?.user) syncServerUserUpdate(d.user);
    notify('Moderation', muted ? 'User muted in chat.' : 'User unmuted.');
  };

  const handleBanUser = async (targetUid: string, banned: boolean, reason: string) => {
    if (!hasStaffCapability(user, 'canBan', fbUser?.email)) {
      throw new Error('Ban permission required.');
    }
    const banReason = banned ? reason || 'Banned by staff' : '';
    if (isFirestoreTargetUid(targetUid)) {
      await updateDoc(doc(db, 'users', targetUid), {
        isBanned: banned,
        banReason,
        updatedAt: serverTimestamp(),
      });
    }
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(`/api/owner/users/${encodeURIComponent(targetUid)}/ban`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ banned, reason }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(d?.error || 'Failed to update ban status.');
    }
    if (d?.user) syncServerUserUpdate(d.user);
    notify('Moderation', banned ? 'User banned.' : 'User unbanned.');
  };

  const handleWarnUser = async (
    targetUid: string,
    reason: string,
    sendDiscordDm: boolean
  ): Promise<{ ok: boolean; note: string }> => {
    if (!hasStaffCapability(user, 'canWarn', fbUser?.email)) {
      return { ok: false, note: 'Warn permission required.' };
    }
    const targetUser = mergedDirectoryUsers.find((u) => u.uid === targetUid);
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(`/api/owner/users/${encodeURIComponent(targetUid)}/warn`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        reason,
        sendDiscordDm,
        discordId: targetUser?.discordId,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, note: d?.error || 'Failed to issue warning.' };
    }
    if (d?.user) syncServerUserUpdate(d.user);

    if (isFirestoreTargetUid(targetUid) && d?.warning) {
      const uRef = doc(db, 'users', targetUid);
      const uSnap = await getDoc(uRef);
      if (uSnap.exists()) {
        const prevWarnings = Array.isArray(uSnap.data().warnings) ? uSnap.data().warnings : [];
        await updateDoc(uRef, {
          warnings: [d.warning, ...prevWarnings].slice(0, 50),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const dmNote = sendDiscordDm
      ? d?.dmResult?.sent
        ? ' · Discord DM sent!'
        : ` · Discord DM not sent (${d?.dmResult?.error || 'unavailable'}).`
      : '';
    const note = `Warning logged for @${targetUser?.username || 'Player'}${dmNote}`;
    notify('Warning Issued', note);
    return { ok: true, note };
  };

  const handleJoinRain = async () => {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    setJoiningRain(true);
    try {
      const headers = buildRobloxHeaders(
        buildDiscordHeaders({ 'Content-Type': 'application/json' })
      );
      if (fbUser) {
        headers['Authorization'] = `Bearer ${await fbUser.getIdToken()}`;
      }
      const res = await fetch('/api/rain/join', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('Rain Pool', data?.error || 'Could not join the Rain Pool.');
        return;
      }
      setRainPool(data);
      playSuccessChime();
      triggerCelebration();
      notify('Rain Pool Joined', `Entered the ${formatGems(data.potGems)} Rain Pool!`);
    } catch {
      notify('Rain Pool', 'Network error while joining the Rain Pool.');
    } finally {
      setJoiningRain(false);
    }
  };

  const handleStartRain = async (
    potGems: number,
    durationMinutes: number
  ): Promise<{ ok: boolean; message: string }> => {
    if (!isOwner) {
      return { ok: false, message: 'Only the Owner can launch a Rain Pool.' };
    }
    try {
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch('/api/rain/start', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ potGems, durationMinutes }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, message: data?.error || 'Could not launch Rain Pool.' };
      }
      setRainPool(data);
      notify('Owner Rain Launched', `${formatGems(potGems)} Gems Rain is live for ${durationMinutes}m.`);
      return { ok: true, message: `Rain Pool launched for ${formatGems(potGems)} Gems (${durationMinutes}m)!` };
    } catch {
      return { ok: false, message: 'Network error launching Rain Pool.' };
    }
  };

  const handleStopRain = async () => {
    if (!isOwner) return;
    try {
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch('/api/rain/stop', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setRainPool(data);
        notify('Owner Rain Ended', 'Rain Pool stopped and winner finalized.');
      }
    } catch {
      // Ignore transient stop error
    }
  };

  const handleSendChat = async (
    text: string,
    replyTo?: { username: string; snippet: string }
  ) => {
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (user.isBanned) {
      notify('Suspended', `Account is banned${user.banReason ? `: ${user.banReason}` : '.'}`);
      return;
    }
    if (isUserActivelyMuted(user)) {
      notify('Muted', `You are muted from chat${user.muteReason ? ` (${user.muteReason})` : '.'}`);
      return;
    }
    if (!fbUser) {
      try {
        const res = await fetch('/api/discord/chat', {
          method: 'POST',
          credentials: 'include',
          headers: buildRobloxHeaders(
            buildDiscordHeaders({ 'Content-Type': 'application/json' })
          ),
          body: JSON.stringify({
            text: text.slice(0, 200),
            replyTo: replyTo || null,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          notify('Chat Error', data?.error || 'Unable to send chat message.');
          return;
        }
        if (data?.message) {
          setServerChatMessages((prev) => [...prev.slice(-59), data.message]);
        }
      } catch {
        notify('Chat Error', 'Unable to reach live chat server.');
      }
      return;
    }
    try {
      const payload: Record<string, unknown> = {
        uid: user.uid,
        robloxId: user.robloxId,
        username: user.username,
        level: 0,
        rankColor: isOwner ? '#fbbf24' : '#38bdf8',
        text: text.slice(0, 200),
        isOwner: Boolean(isOwner),
        isAnnouncement: false,
        replyTo: replyTo || null,
        createdAt: serverTimestamp(),
      };
      const avatarSrc = user.avatarUrl || avatars[user.robloxId];
      if (avatarSrc) payload.avatarUrl = avatarSrc;
      await addDoc(collection(db, 'chat'), payload);
    } catch (err) {
      const msg = handleFirestoreError(err, OperationType.CREATE, 'chat');
      notify('Chat Error', msg);
    }
  };

  const handleBroadcastChat = async (text: string) => {
    if (!user || !canAccessPanel) return;
    if (!fbUser) {
      try {
        const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
        const res = await fetch('/api/discord/chat', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ text: `[ANNOUNCEMENT] ${text.slice(0, 180)}` }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.message) {
          setServerChatMessages((prev) => [...prev.slice(-59), data.message]);
        }
      } catch {
        // Ignore transient network errors
      }
      return;
    }
    try {
      const payload: Record<string, unknown> = {
        uid: user.uid,
        robloxId: user.robloxId,
        username: user.username,
        level: 0,
        rankColor: '#fbbf24',
        text: text.slice(0, 200),
        isOwner: true,
        isAnnouncement: true,
        replyTo: null,
        createdAt: serverTimestamp(),
      };
      if (user.avatarUrl) payload.avatarUrl = user.avatarUrl;
      await addDoc(collection(db, 'chat'), payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'chat');
    }
  };

  const handleClearChat = async () => {
    if (!canAccessPanel || !fbUser) return;
    try {
      const snap = await getDocs(query(collection(db, 'chat'), limit(60)));
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      notify('Chat Cleared', 'All chat messages removed.');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'chat');
    }
  };

  const handleInspectPlayer = (
    username: string,
    targetUid: string,
    userId: number,
    targetIsOwner?: boolean
  ) => {
    if (user && (targetUid === user.uid || username === user.username)) {
      setInspectedProfile(user);
      return;
    }
    const lbEntry = leaderboard.find((l) => l.uid === targetUid);
    setInspectedProfile({
      uid: targetUid,
      id: userId,
      robloxId: userId,
      username,
      robloxUsername: username,
      displayName: username,
      level: 0,
      xpPercent: 0,
      rank: targetIsOwner ? 'Owner' : 'Player',
      avatarUrl: avatars[userId] || lbEntry?.avatarUrl || '',
      gems: 0,
      inventory: [],
      totalWagered: lbEntry?.totalWagered || 0,
      netProfit: 0,
      biggestWin: 0,
      played: 0,
      won: 0,
      lost: 0,
      isVerified: true,
    });
  };

  const handleCreateDepositRequest = async (
    items: PetItem[],
    gemAmount: number,
    note: string
  ): Promise<{ ticketUrl?: string | null; ticketError?: string | null }> => {
    if (!user) return {};
    const cleanItems = items.map(sanitizePetForFirestore);
    const roundedGems = Math.max(0, Math.round(Number(gemAmount) || 0));
    const tradeId = `tr-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    let ticketChannelId: string | null = null;
    let ticketUrl: string | null = null;
    let ticketError: string | null = null;

    try {
      const headers = buildDiscordHeaders({ 'Content-Type': 'application/json' });
      if (fbUser) {
        headers['Authorization'] = `Bearer ${await fbUser.getIdToken()}`;
      }
      const ticketRes = await fetch('/api/discord/tickets/create', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          tradeId,
          type: 'deposit',
          items: cleanItems,
          gemAmount: roundedGems,
          note: note.slice(0, 200),
          robloxId: user.robloxId,
          robloxUsername: user.username,
          discordId: user.discordId,
          discordUsername: user.discordUsername,
          holderRobloxUsername: siteConfig.holderRobloxUsername,
        }),
      });
      const ticketData = await ticketRes.json().catch(() => ({}));
      ticketChannelId = typeof ticketData?.ticketChannelId === 'string' ? ticketData.ticketChannelId : null;
      ticketUrl = typeof ticketData?.ticketUrl === 'string' ? ticketData.ticketUrl : null;
      ticketError = typeof ticketData?.ticketError === 'string' ? ticketData.ticketError : null;
    } catch {
      ticketError = 'Could not reach Discord ticket service.';
    }

    if (fbUser) {
      try {
        const payload: Record<string, unknown> = {
          uid: user.uid,
          robloxId: user.robloxId,
          robloxUsername: user.username,
          type: 'deposit',
          items: cleanItems,
          gemAmount: roundedGems,
          status: 'pending',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (note) payload.note = note.slice(0, 200);
        if (user.discordId) payload.discordId = user.discordId;
        if (user.discordUsername) payload.discordUsername = user.discordUsername;
        if (ticketChannelId) payload.ticketChannelId = ticketChannelId;
        if (ticketUrl) payload.ticketUrl = ticketUrl;
        await setDoc(doc(db, 'trades', tradeId), payload);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `trades/${tradeId}`);
      }
    } else if (discordSession?.connected) {
      const latest = await fetchDiscordAuthStatus().catch(() => null);
      if (latest?.connected) {
        setDiscordSession(latest);
        applyDiscordSessionAsUser(latest);
      }
    }

    notify(
      'Deposit Ticket Opened',
      ticketUrl
        ? `Private Discord ticket opened for @${siteConfig.holderRobloxUsername}.`
        : `Trade or PS99 Mail @${siteConfig.holderRobloxUsername} to confirm.`
    );
    return { ticketUrl, ticketError };
  };

  const handleCancelTrade = async (tradeId: string) => {
    try {
      if (fbUser) {
        await updateDoc(doc(db, 'trades', tradeId), {
          status: 'declined',
          updatedAt: serverTimestamp(),
        });
      }
      const headers = buildDiscordHeaders({ 'Content-Type': 'application/json' });
      if (fbUser) {
        headers['Authorization'] = `Bearer ${await fbUser.getIdToken()}`;
      }
      await fetch('/api/discord/tickets/cancel', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ tradeId }),
      }).catch(() => {});

      if (!fbUser && discordSession?.connected) {
        const latest = await fetchDiscordAuthStatus().catch(() => null);
        if (latest?.connected) {
          setDiscordSession(latest);
          applyDiscordSessionAsUser(latest);
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `trades/${tradeId}`);
    }
  };

  const handleWithdrawGems = async (amount: number): Promise<{ ok: boolean; error?: string }> => {
    if (!user || amount <= 0 || amount > user.gems) {
      return { ok: false, error: 'Insufficient Gems balance.' };
    }
    const rounded = Math.round(amount);
    const tradeId = `tr-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    if (!fbUser && discordSession?.connected) {
      const res = await fetch('/api/discord/tickets/create', {
        method: 'POST',
        credentials: 'include',
        headers: buildDiscordHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tradeId,
          type: 'withdraw_gems',
          items: [],
          gemAmount: rounded,
          robloxId: user.robloxId,
          robloxUsername: user.username,
          holderRobloxUsername: siteConfig.holderRobloxUsername,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const errorText = err.error || 'Could not queue withdrawal.';
        notify('Withdraw Failed', errorText);
        return { ok: false, error: errorText };
      }
      const latest = await fetchDiscordAuthStatus().catch(() => null);
      if (latest?.connected) {
        setDiscordSession(latest);
        applyDiscordSessionAsUser(latest);
      }
      notify('Withdrawal Queued', `Private ticket opened for ${formatGems(rounded)} Gems.`);
      return { ok: true };
    }

    if (!fbUser) {
      return {
        ok: false,
        error: 'Link Discord or Connect Google in Sign In to open withdrawal tickets.',
      };
    }

    let ticketChannelId: string | null = null;
    let ticketUrl: string | null = null;
    if (user.discordId) {
      try {
        const idToken = await fbUser.getIdToken();
        const ticketRes = await fetch('/api/discord/tickets/create', {
          method: 'POST',
          credentials: 'include',
          headers: buildDiscordHeaders({
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          }),
          body: JSON.stringify({
            tradeId,
            type: 'withdraw_gems',
            items: [],
            gemAmount: rounded,
            robloxId: user.robloxId,
            robloxUsername: user.username,
            discordId: user.discordId,
            discordUsername: user.discordUsername,
            holderRobloxUsername: siteConfig.holderRobloxUsername,
          }),
        });
        const td = await ticketRes.json().catch(() => ({}));
        ticketChannelId = td?.ticketChannelId || null;
        ticketUrl = td?.ticketUrl || null;
      } catch {
        // Non-blocking
      }
    }

    try {
      await runTransaction(db, async (tx) => {
        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const curGems = Math.max(0, Math.round(Number(uSnap.data().gems) || 0));
        if (curGems < rounded) throw new Error('Insufficient Gems balance.');
        tx.update(uRef, {
          gems: curGems - rounded,
          updatedAt: serverTimestamp(),
        });
        const tradeDoc: Record<string, unknown> = {
          uid: user.uid,
          robloxId: user.robloxId,
          robloxUsername: user.username,
          type: 'withdraw_gems',
          items: [],
          gemAmount: rounded,
          status: 'pending',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (user.discordId) tradeDoc.discordId = user.discordId;
        if (user.discordUsername) tradeDoc.discordUsername = user.discordUsername;
        if (ticketChannelId) tradeDoc.ticketChannelId = ticketChannelId;
        if (ticketUrl) tradeDoc.ticketUrl = ticketUrl;

        tx.set(doc(db, 'trades', tradeId), tradeDoc);
        tx.set(doc(collection(db, 'transactions')), {
          uid: user.uid,
          type: 'withdraw_gems',
          description: `Queued Gem Withdrawal (${formatGems(rounded)})`,
          amount: -rounded,
          status: 'Pending',
          createdAt: serverTimestamp(),
        });
      });
      notify('Withdrawal Queued', `Requested ${formatGems(rounded)} Gems from @${siteConfig.holderRobloxUsername}.`);
      return { ok: true };
    } catch (err) {
      const errorText = handleFirestoreError(err, OperationType.CREATE, 'trades');
      notify('Withdraw Failed', errorText);
      return { ok: false, error: errorText };
    }
  };

  const handleWithdrawPets = async (petIds: string[]): Promise<{ ok: boolean; error?: string }> => {
    if (!user || petIds.length === 0) {
      return { ok: false, error: 'Select at least one pet from your Vault.' };
    }
    const withdrawn = user.inventory.filter((p) => petIds.includes(p.id)).map(sanitizePetForFirestore);
    if (withdrawn.length === 0) {
      return { ok: false, error: 'Selected pets could not be found.' };
    }
    const val = withdrawn.reduce((a, p) => a + p.value, 0);
    const tradeId = `tr-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    if (!fbUser && discordSession?.connected) {
      const res = await fetch('/api/discord/tickets/create', {
        method: 'POST',
        credentials: 'include',
        headers: buildDiscordHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tradeId,
          type: 'withdraw_items',
          items: withdrawn,
          gemAmount: 0,
          robloxId: user.robloxId,
          robloxUsername: user.username,
          holderRobloxUsername: siteConfig.holderRobloxUsername,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const errorText = err.error || 'Could not queue withdrawal.';
        notify('Withdraw Failed', errorText);
        return { ok: false, error: errorText };
      }
      setSelectedPetIds([]);
      const latest = await fetchDiscordAuthStatus().catch(() => null);
      if (latest?.connected) {
        setDiscordSession(latest);
        applyDiscordSessionAsUser(latest);
      }
      notify('Pet Withdrawal Queued', `Private ticket opened for ${withdrawn.length} pet(s).`);
      return { ok: true };
    }

    if (!fbUser) {
      return {
        ok: false,
        error: 'Link Discord or Connect Google in Sign In to open withdrawal tickets.',
      };
    }

    let ticketChannelId: string | null = null;
    let ticketUrl: string | null = null;
    if (user.discordId) {
      try {
        const idToken = await fbUser.getIdToken();
        const ticketRes = await fetch('/api/discord/tickets/create', {
          method: 'POST',
          credentials: 'include',
          headers: buildDiscordHeaders({
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          }),
          body: JSON.stringify({
            tradeId,
            type: 'withdraw_items',
            items: withdrawn,
            gemAmount: 0,
            robloxId: user.robloxId,
            robloxUsername: user.username,
            discordId: user.discordId,
            discordUsername: user.discordUsername,
            holderRobloxUsername: siteConfig.holderRobloxUsername,
          }),
        });
        const td = await ticketRes.json().catch(() => ({}));
        ticketChannelId = td?.ticketChannelId || null;
        ticketUrl = td?.ticketUrl || null;
      } catch {
        // Non-blocking
      }
    }

    try {
      await runTransaction(db, async (tx) => {
        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const curInv: PetItem[] = Array.isArray(uSnap.data().inventory) ? uSnap.data().inventory : [];
        const remaining = curInv.filter((p) => !petIds.includes(p.id));
        tx.update(uRef, {
          inventory: remaining,
          updatedAt: serverTimestamp(),
        });
        const tradeDoc: Record<string, unknown> = {
          uid: user.uid,
          robloxId: user.robloxId,
          robloxUsername: user.username,
          type: 'withdraw_items',
          items: withdrawn,
          gemAmount: 0,
          status: 'pending',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (user.discordId) tradeDoc.discordId = user.discordId;
        if (user.discordUsername) tradeDoc.discordUsername = user.discordUsername;
        if (ticketChannelId) tradeDoc.ticketChannelId = ticketChannelId;
        if (ticketUrl) tradeDoc.ticketUrl = ticketUrl;

        tx.set(doc(db, 'trades', tradeId), tradeDoc);
        tx.set(doc(collection(db, 'transactions')), {
          uid: user.uid,
          type: 'withdraw_items',
          description: `Queued Item Withdrawal (${withdrawn.length} PS99 pets)`,
          amount: -val,
          status: 'Pending',
          createdAt: serverTimestamp(),
        });
      });
      setSelectedPetIds([]);
      notify('Pet Withdrawal Queued', `Trade @${siteConfig.holderRobloxUsername} in PS99 to claim.`);
      return { ok: true };
    } catch (err) {
      const errorText = handleFirestoreError(err, OperationType.CREATE, 'trades');
      notify('Withdraw Failed', errorText);
      return { ok: false, error: errorText };
    }
  };

  const handleProcessTradeByOwner = async (
    trade: TradeRequest,
    action: 'in_trade' | 'completed' | 'declined'
  ) => {
    if (!hasStaffCapability(user, 'canManageTrades', fbUser?.email) || !user) return;
    try {
      const authHdrs = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      if (fbUser && !trade.uid.startsWith('discord_') && !trade.uid.startsWith('roblox_')) {
        await runTransaction(db, async (tx) => {
          const tRef = doc(db, 'trades', trade.id);
          const tSnap = await tx.get(tRef);
          if (!tSnap.exists()) return;
          const curStatus = tSnap.data().status;
          if (curStatus === 'completed' || curStatus === 'declined') return;

          const uRef = doc(db, 'users', trade.uid);
          const uSnap = await tx.get(uRef);

          if (action === 'completed' && uSnap.exists() && trade.type === 'deposit') {
            const ud = uSnap.data();
            const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
            const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
            const added = trade.items.map((p, idx) =>
              sanitizePetForFirestore({
                ...p,
                id: `${p.id}-dep-${Date.now()}-${idx}`,
              })
            );
            const totalPetRap = added.reduce((a, p) => a + p.value, 0);
            const addedGems = Math.max(0, Math.round(Number(trade.gemAmount) || 0));

            tx.update(uRef, {
              gems: curGems + addedGems,
              inventory: [...added, ...curInv].slice(0, 100),
              updatedAt: serverTimestamp(),
            });

            const parts: string[] = [];
            if (added.length > 0) parts.push(`${added.length} pet(s)`);
            if (addedGems > 0) parts.push(`${formatGems(addedGems)} Gems`);

            tx.set(doc(collection(db, 'transactions')), {
              uid: trade.uid,
              type: 'deposit',
              description: `PS99 Deposit Confirmed (${parts.join(' + ') || 'Custom'})`,
              amount: totalPetRap + addedGems,
              status: 'Confirmed',
              createdAt: serverTimestamp(),
            });
          }

          // Refund reserved items/gems if Owner declines a withdrawal
          if (action === 'declined' && uSnap.exists()) {
            if (trade.type === 'withdraw_gems' && trade.gemAmount > 0) {
              const curGems = Math.max(0, Math.round(Number(uSnap.data().gems) || 0));
              tx.update(uRef, {
                gems: curGems + trade.gemAmount,
                updatedAt: serverTimestamp(),
              });
            } else if (trade.type === 'withdraw_items' && trade.items.length > 0) {
              const curInv: PetItem[] = Array.isArray(uSnap.data().inventory)
                ? uSnap.data().inventory
                : [];
              tx.update(uRef, {
                inventory: [...trade.items.map(sanitizePetForFirestore), ...curInv].slice(0, 100),
                updatedAt: serverTimestamp(),
              });
            }
          }

          tx.update(tRef, {
            status: action,
            handledBy: user.username,
            handledVia: 'onsite',
            updatedAt: serverTimestamp(),
          });
        });
      }

      // Sync onsite approval/decline back to the live Discord ticket embed
      await fetch('/api/discord/tickets/sync-status', {
        method: 'POST',
        credentials: 'include',
        headers: authHdrs,
        body: JSON.stringify({
          tradeId: trade.id,
          action,
          handledBy: user.username,
          holderRobloxUsername: siteConfig.holderRobloxUsername,
        }),
      }).catch(() => {});

      // Refresh admin tickets list immediately
      const ticketRefresh = await fetch('/api/discord/admin/tickets', {
        credentials: 'include',
        headers: await buildAuthHeaders(),
      }).catch(() => null);
      if (ticketRefresh?.ok) {
        const td = await ticketRefresh.json().catch(() => null);
        if (Array.isArray(td?.tickets)) {
          setDiscordTickets(
            td.tickets.map((t: any) => ({
              id: String(t.id),
              uid: String(t.firebaseUid || t.uid),
              robloxId: Number(t.robloxId || 0),
              robloxUsername: String(t.robloxUsername || ''),
              type: t.type,
              note: typeof t.note === 'string' ? t.note : undefined,
              items: Array.isArray(t.items) ? t.items : [],
              gemAmount: Math.max(0, Math.round(Number(t.gemAmount) || 0)),
              status: t.status || 'pending',
              handledBy: typeof t.handledBy === 'string' ? t.handledBy : undefined,
              handledVia: t.handledVia,
              discordId: t.discordId,
              discordUsername: t.discordUsername,
              ticketChannelId: t.ticketChannelId,
              ticketUrl: t.ticketUrl,
              createdAtText: t.createdAtMs
                ? new Date(Number(t.createdAtMs)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : 'Just now',
            }))
          );
        }
      }

      notify('Trade Updated', `@${trade.robloxUsername} request marked ${action.replace('_', ' ')}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `trades/${trade.id}`);
    }
  };

  const handleUpdateSiteConfig = async (next: SiteConfig) => {
    if (!hasStaffCapability(user, 'canManageTrades', fbUser?.email) && !isOwner) return;
    if (!fbUser) {
      setSiteConfig(next);
      return;
    }
    try {
      await setDoc(doc(db, 'siteConfig', 'main'), {
        holderRobloxUsername: next.holderRobloxUsername.trim() || OWNER_USERNAME,
        tradeServerUrl: next.tradeServerUrl.trim(),
        queueOpen: next.queueOpen,
        showHolidayLights: next.showHolidayLights,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'siteConfig/main');
    }
  };

  const handleOpenJoinDuel = (room: DiceRoom) => {
    if (!user || !fbUser) {
      setAuthOpen(true);
      return;
    }
    const isBotHostedForOwner = isOwner && isBotMatch(room);
    if (room.status !== 'waiting' || (room.createdByUid === user.uid && !isBotHostedForOwner)) {
      setActiveMatchRoomId(room.id);
      return;
    }
    setWagerModal({ mode: 'join-duel', room });
  };

  const handlePostTestBotMatch = async (
    payload: TestBotPostPayload
  ): Promise<{ ok: boolean; message: string }> => {
    if (!isOwner || !user) {
      return { ok: false, message: 'Test Bot is strictly restricted to the Owner account.' };
    }
    if (!fbUser) {
      return {
        ok: false,
        message: 'Connect Google Cloud Sync in Sign-In so Firestore can post and settle live Test Bot matches.',
      };
    }
    const cleanPets = payload.pets.map(sanitizePetForFirestore);
    const totalWager = Math.round(
      cleanPets.reduce((acc, p) => acc + p.value, 0) + Math.max(0, Math.round(payload.gemAmount))
    );
    if (totalWager <= 0) {
      return { ok: false, message: 'Bot wager must be greater than 0.' };
    }

    try {
      if (payload.grantGemsToOwner) {
        const grantDelta = computeTestBotGemGrant(
          totalWager,
          payload.grantGemsToOwner
        );
        if (grantDelta > 0) {
          await handleAdjustUserGemsByOwner(
            user.uid,
            grantDelta,
            'Owner Test Bot Auto-Fund'
          );
        }
      }

      if (payload.gameType === 'coinflip') {
        const docPayload = buildTestBotCoinflipPayload({
          ownerUid: user.uid,
          botName: payload.botName,
          gemAmount: payload.gemAmount,
          pets: cleanPets,
          side: payload.coinSide,
          seedCommitment: randomHex64(),
        });
        await setDoc(doc(db, 'coinflips', docPayload.id), {
          ...docPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        playGemGrant();
        return {
          ok: true,
          message: `Posted Test Bot Coinflip (${docPayload.leftPlayer.username} · ${formatGems(totalWager)})!`,
        };
      }

      if (payload.gameType === 'classic-dice' || payload.gameType === 'color-dice') {
        const docPayload = buildTestBotDicePayload({
          ownerUid: user.uid,
          botName: payload.botName,
          gemAmount: payload.gemAmount,
          pets: cleanPets,
          mode: payload.gameType === 'color-dice' ? 'color' : 'classic',
          firstTo: payload.firstTo,
          colors: payload.diceColors,
          seedCommitment: randomHex64(),
        });
        await setDoc(doc(db, 'rooms', docPayload.id), {
          ...docPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        playGemGrant();
        return {
          ok: true,
          message: `Posted Test Bot ${docPayload.mode === 'color' ? 'Color' : 'Classic'} Dice room (${formatGems(totalWager)})!`,
        };
      }

      // Jackpot Vault entry
      const existingRoundId = activeJackpot?.id;
      const roundId = existingRoundId || `jp-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
      const entryIndex = activeJackpot ? activeJackpot.entries.length : 0;
      const botEntry = buildTestBotJackpotEntry({
        botName: payload.botName,
        gemAmount: payload.gemAmount,
        pets: cleanPets,
        color: JACKPOT_COLORS[entryIndex % JACKPOT_COLORS.length],
      });

      await runTransaction(db, async (tx) => {
        const jRef = doc(db, 'jackpots', roundId);
        const jSnap = existingRoundId ? await tx.get(jRef) : null;
        if (jSnap && jSnap.exists() && jSnap.data().status === 'waiting') {
          const jd = jSnap.data();
          const curEntries: JackpotEntry[] = Array.isArray(jd.entries) ? jd.entries : [];
          const nextEntries = [...curEntries, botEntry];
          const uniqueUids = new Set(nextEntries.map((e) => e.uid));
          const curEndsAtMs = Number(jd.endsAtMs || 0);
          const nextEndsAtMs =
            uniqueUids.size >= 2 && curEndsAtMs === 0 ? Math.round(Date.now() + 20000) : curEndsAtMs;
          tx.update(jRef, {
            entries: nextEntries,
            totalValue: Math.round(Number(jd.totalValue || 0) + botEntry.wagerValue),
            endsAtMs: nextEndsAtMs,
            updatedAt: serverTimestamp(),
          });
        } else {
          const newId = `jp-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          tx.set(doc(db, 'jackpots', newId), {
            id: newId,
            status: 'waiting',
            totalValue: botEntry.wagerValue,
            endsAtMs: 0,
            seedCommitment: randomHex64(),
            entries: [botEntry],
            winnerUid: null,
            winnerUsername: null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      });

      playGemGrant();
      return {
        ok: true,
        message: `Bot "${botEntry.username}" joined Jackpot Vault for ${formatGems(totalWager)}!`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to post Test Bot match.',
      };
    }
  };

  const handleClearTestBotMatches = async (): Promise<number> => {
    if (!isOwner || !fbUser) return 0;
    let count = 0;
    const waitingBotRooms = rooms.filter((r) => isBotMatch(r) && r.status === 'waiting');
    const waitingBotFlips = coinflips.filter((c) => isBotMatch(c) && c.status === 'waiting');

    await Promise.all([
      ...waitingBotRooms.map(async (r) => {
        await deleteDoc(doc(db, 'rooms', r.id));
        count += 1;
      }),
      ...waitingBotFlips.map(async (f) => {
        await deleteDoc(doc(db, 'coinflips', f.id));
        count += 1;
      }),
    ]);

    if (activeJackpot && activeJackpot.entries.some((e) => isBotUid(e.uid))) {
      const humanEntries = activeJackpot.entries.filter((e) => !isBotUid(e.uid));
      const jRef = doc(db, 'jackpots', activeJackpot.id);
      if (humanEntries.length === 0) {
        await deleteDoc(jRef);
      } else {
        await updateDoc(jRef, {
          entries: humanEntries,
          totalValue: humanEntries.reduce((s, e) => s + e.wagerValue, 0),
          endsAtMs: humanEntries.length < 2 ? 0 : activeJackpot.endsAtMs,
          updatedAt: serverTimestamp(),
        });
      }
      count += 1;
    }

    notify('Test Bot Cleared', `Removed ${count} waiting Test Bot match(es).`);
    return count;
  };

  const handleCreateDuel = async (payload: {
    pets: PetItem[];
    gemAmount: number;
    firstTo: 3 | 5;
    duelMode: DiceDuelMode;
    diceColors: [DiceColor, DiceColor];
  }): Promise<boolean> => {
    if (!user || !fbUser) {
      setAuthOpen(true);
      return false;
    }
    if (user.isBanned) {
      notify('Account Suspended', 'Banned accounts cannot create PvP duels.');
      return false;
    }
    const cleanPets = payload.pets.map(sanitizePetForFirestore);
    const gemBet = Math.max(0, Math.round(payload.gemAmount));
    const petsValue = cleanPets.reduce((a, p) => a + p.value, 0);
    const wagerValue = Math.round(petsValue + gemBet);
    if (wagerValue <= 0) return false;

    const duelMode: DiceDuelMode = payload.duelMode === 'color' ? 'color' : 'classic';
    const pickedColors: [DiceColor, DiceColor] =
      Array.isArray(payload.diceColors) && payload.diceColors.length === 2
        ? [payload.diceColors[0], payload.diceColors[1]]
        : ['Red', 'Green'];

    const petIdsToLock = new Set(cleanPets.map((p) => p.id));
    const roomId = `room-${Date.now()}-${Math.floor(Math.random() * 9999)}`;

    try {
      await runTransaction(db, async (tx) => {
        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const ud = uSnap.data();
        const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
        const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
        const remaining = curInv.filter((p) => !petIdsToLock.has(p.id));
        if (cleanPets.length > 0 && curInv.length - remaining.length !== cleanPets.length) {
          throw new Error('Selected pets are no longer in your vault.');
        }
        if (curGems < gemBet) {
          throw new Error('Insufficient Gems balance.');
        }

        tx.update(uRef, {
          gems: curGems - gemBet,
          inventory: remaining,
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'rooms', roomId), {
          id: roomId,
          createdByUid: user.uid,
          status: 'waiting',
          mode: duelMode,
          firstTo: payload.firstTo === 5 ? 5 : 3,
          leftScore: 0,
          rightScore: 0,
          totalValue: wagerValue,
          seedCommitment: randomHex64(),
          clientSeed: `99flip-${Math.floor(Math.random() * 99999)}`,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          leftPlayer: {
            uid: user.uid,
            userId: user.robloxId,
            username: user.username,
            level: 0,
            rank: isOwner ? 'Owner' : 'Player',
            avatarUrl: user.avatarUrl || avatars[user.robloxId] || '',
            colors: pickedColors,
            wagerValue,
            pets: cleanPets,
            gemAmount: gemBet,
          },
          rightPlayer: null,
          rounds: [],
        });
      });

      setActiveMatchRoomId(roomId);
      notify(
        duelMode === 'color' ? 'Color Dice Duel Created' : 'Classic Dice Duel Created',
        `Room opened for ${formatGems(wagerValue)} — auto-rolls once opponent joins.`
      );
      return true;
    } catch (err) {
      notify('Cannot Create Duel', err instanceof Error ? err.message : 'Unable to create room.');
      return false;
    }
  };

  const handleJoinDuel = async (
    room: DiceRoom,
    payload: { pets: PetItem[]; gemAmount: number; diceColors: [DiceColor, DiceColor] }
  ): Promise<boolean> => {
    if (!user || !fbUser) return false;
    if (user.isBanned) {
      notify('Account Suspended', 'Banned accounts cannot join PvP duels.');
      return false;
    }
    const cleanPets = payload.pets.map(sanitizePetForFirestore);
    const gemBet = Math.max(0, Math.round(payload.gemAmount));
    const totalWager = Math.round(cleanPets.reduce((a, p) => a + p.value, 0) + gemBet);
    const petIdsToLock = new Set(cleanPets.map((p) => p.id));

    try {
      await runTransaction(db, async (tx) => {
        const rRef = doc(db, 'rooms', room.id);
        const rSnap = await tx.get(rRef);
        if (!rSnap.exists()) throw new Error('Room no longer exists.');
        const rd = rSnap.data();
        if (rd.status !== 'waiting') throw new Error('Room already started.');
        const isBotHostedForOwner = isOwner && isBotUid(rd.leftPlayer?.uid);
        if (rd.createdByUid === user.uid && !isBotHostedForOwner) {
          throw new Error('You cannot join your own room.');
        }

        const target = Number(rd.leftPlayer?.wagerValue || 0);
        const minReq = Math.max(1, Math.floor(target * 0.9));
        const maxReq = Math.ceil(target * 1.1);
        if (totalWager < minReq || totalWager > maxReq) {
          throw new Error('Wager must be within ±10% of the room value.');
        }

        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const ud = uSnap.data();
        const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
        const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
        const remaining = curInv.filter((p) => !petIdsToLock.has(p.id));
        if (cleanPets.length > 0 && curInv.length - remaining.length !== cleanPets.length) {
          throw new Error('Selected pets are no longer in your vault.');
        }
        if (curGems < gemBet) throw new Error('Insufficient Gems balance.');

        const joinedColors: [DiceColor, DiceColor] =
          rd.mode === 'color' && Array.isArray(payload.diceColors) && payload.diceColors.length === 2
            ? [payload.diceColors[0], payload.diceColors[1]]
            : ['Purple', 'Blue'];

        tx.update(uRef, {
          gems: curGems - gemBet,
          inventory: remaining,
          updatedAt: serverTimestamp(),
        });

        tx.update(rRef, {
          status: 'live',
          totalValue: Math.round(target + totalWager),
          rightPlayer: {
            uid: user.uid,
            userId: user.robloxId,
            username: user.username,
            level: 0,
            rank: isOwner ? 'Owner' : 'Player',
            avatarUrl: user.avatarUrl || avatars[user.robloxId] || '',
            colors: joinedColors,
            wagerValue: totalWager,
            pets: cleanPets,
            gemAmount: gemBet,
          },
          updatedAt: serverTimestamp(),
        });
      });

      setActiveMatchRoomId(room.id);
      return true;
    } catch (err) {
      notify('Cannot Join Duel', err instanceof Error ? err.message : 'Unable to join room.');
      return false;
    }
  };

  const handleCancelDuel = async (room: DiceRoom) => {
    if (!user || !fbUser) return;
    try {
      await runTransaction(db, async (tx) => {
        const rRef = doc(db, 'rooms', room.id);
        const rSnap = await tx.get(rRef);
        if (!rSnap.exists()) return;
        const rd = rSnap.data();
        if (rd.status !== 'waiting' || rd.createdByUid !== user.uid) {
          throw new Error('Room can no longer be canceled.');
        }

        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (uSnap.exists()) {
          const ud = uSnap.data();
          const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
          const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
          const lp = rd.leftPlayer;
          const refundPets: PetItem[] = Array.isArray(lp?.pets)
            ? lp.pets.map(sanitizePetForFirestore)
            : [];
          const refundGems = Math.max(
            0,
            Math.round(Number(lp?.gemAmount ?? (refundPets.length === 0 ? lp?.wagerValue : 0)) || 0)
          );

          tx.update(uRef, {
            gems: curGems + refundGems,
            inventory: [...refundPets, ...curInv].slice(0, 100),
            updatedAt: serverTimestamp(),
          });
        }

        tx.delete(rRef);
      });
      if (activeMatchRoomId === room.id) setActiveMatchRoomId(null);
      notify('Duel Canceled', 'Your wagered Pets & Gems were returned.');
    } catch (err) {
      notify('Cannot Cancel', err instanceof Error ? err.message : 'Unable to cancel duel.');
    }
  };

  const handleAdvanceAutoRound = async (room: DiceRoom) => {
    if (!fbUser) return;
    try {
      await runTransaction(db, async (tx) => {
        const rRef = doc(db, 'rooms', room.id);
        const snap = await tx.get(rRef);
        if (!snap.exists()) return;
        const rd = snap.data();
        if (rd.status !== 'live' || !rd.rightPlayer) return;

        const curRounds = Array.isArray(rd.rounds) ? rd.rounds : [];
        if (curRounds.length !== room.rounds.length) return;

        const firstTo = Number(rd.firstTo || 3);
        const curLeft = Math.round(Number(rd.leftScore) || 0);
        const curRight = Math.round(Number(rd.rightScore) || 0);
        if (curLeft >= firstTo || curRight >= firstTo) return;

        const nextRoundNum = curRounds.length + 1;
        const leftColors: DiceColor[] = Array.isArray(rd.leftPlayer?.colors)
          ? rd.leftPlayer.colors
          : ['Red', 'Green'];
        const rightColors: DiceColor[] = Array.isArray(rd.rightPlayer?.colors)
          ? rd.rightPlayer.colors
          : ['Purple', 'Blue'];

        const roundResult =
          rd.mode === 'color'
            ? rollColorDuelRound(nextRoundNum, leftColors, rightColors)
            : rollClassicDuelRound(nextRoundNum);

        const nextLeft = curLeft + (roundResult.roundWinner === 'left' ? 1 : 0);
        const nextRight = curRight + (roundResult.roundWinner === 'right' ? 1 : 0);
        const finished = nextLeft >= firstTo || nextRight >= firstTo;

        tx.update(rRef, {
          leftScore: nextLeft,
          rightScore: nextRight,
          status: finished ? 'completed' : 'live',
          rounds: [...curRounds, roundResult],
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      if (!isPermissionDeniedError(err)) {
        console.error('Auto-roll advance error:', err);
      }
    }
  };

  const handleTakeTaxToOwner = async (gems: number, petIds: string[]) => {
    if (!isOwner || !user || !fbUser) return;
    const requestedGems = Math.max(0, Math.round(gems));
    const petSet = new Set(petIds);

    try {
      await runTransaction(db, async (tx) => {
        const tRef = doc(db, 'taxTreasury', 'main');
        const uRef = doc(db, 'users', user.uid);
        const [tSnap, uSnap] = await Promise.all([tx.get(tRef), tx.get(uRef)]);
        if (!tSnap.exists() || !uSnap.exists()) return;

        const td = tSnap.data();
        const ud = uSnap.data();
        const curTaxGems = Math.max(0, Math.round(Number(td.gems) || 0));
        const curTaxPets: PetItem[] = Array.isArray(td.pets) ? td.pets : [];
        const actualGems = Math.min(curTaxGems, requestedGems);
        const takenPets = curTaxPets.filter((p) => petSet.has(p.id));
        const remainingTaxPets = curTaxPets.filter((p) => !petSet.has(p.id));
        if (actualGems <= 0 && takenPets.length === 0) return;

        const curUserGems = Math.max(0, Math.round(Number(ud.gems) || 0));
        const curUserInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
        const grantedPets = takenPets.map((p, idx) =>
          sanitizePetForFirestore({
            ...p,
            id: `${p.id}-own-${Date.now()}-${idx}`,
          })
        );
        const takenRap = takenPets.reduce((acc, p) => acc + Math.max(0, Math.round(p.value || 0)), 0);

        const histEntry: TaxTreasuryHistoryItem = {
          id: `th-${Date.now()}`,
          action: 'take',
          summary: `Took ${formatGems(actualGems)} Gems & ${takenPets.length} pet(s) to @${user.username}`,
          gemsDelta: -actualGems,
          petsCount: takenPets.length,
          createdAtMs: Date.now(),
        };
        const curHist: TaxTreasuryHistoryItem[] = Array.isArray(td.history) ? td.history : [];

        tx.update(tRef, {
          gems: curTaxGems - actualGems,
          pets: remainingTaxPets,
          history: [histEntry, ...curHist].slice(0, 20),
          updatedAt: serverTimestamp(),
        });

        tx.update(uRef, {
          gems: curUserGems + actualGems,
          inventory: [...grantedPets, ...curUserInv].slice(0, 100),
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(collection(db, 'transactions')), {
          uid: user.uid,
          type: 'owner_grant',
          description: `Tax Vault Claim (+${formatGems(actualGems)} Gems, ${takenPets.length} pets)`,
          amount: actualGems + takenRap,
          status: 'Confirmed',
          createdAt: serverTimestamp(),
        });
      });
      playSuccessChime();
      notify('Tax Vault Claimed', 'Transferred selected tax assets to your Vault.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'taxTreasury/main');
    }
  };

  const handleGiveawayFromTax = async (
    targetUid: string,
    gems: number,
    petIds: string[],
    announce: boolean
  ) => {
    if (!isOwner || !user || !fbUser) return;
    const requestedGems = Math.max(0, Math.round(gems));
    const petSet = new Set(petIds);
    let recipientName = 'Player';
    let sentGems = 0;
    let sentPetsCount = 0;

    try {
      await runTransaction(db, async (tx) => {
        const tRef = doc(db, 'taxTreasury', 'main');
        const uRef = doc(db, 'users', targetUid);
        const [tSnap, uSnap] = await Promise.all([tx.get(tRef), tx.get(uRef)]);
        if (!tSnap.exists() || !uSnap.exists()) return;

        const td = tSnap.data();
        const ud = uSnap.data();
        recipientName = String(ud.robloxUsername || ud.displayName || 'Player');

        const curTaxGems = Math.max(0, Math.round(Number(td.gems) || 0));
        const curTaxPets: PetItem[] = Array.isArray(td.pets) ? td.pets : [];
        const actualGems = Math.min(curTaxGems, requestedGems);
        const giftedPets = curTaxPets.filter((p) => petSet.has(p.id));
        const remainingTaxPets = curTaxPets.filter((p) => !petSet.has(p.id));
        if (actualGems <= 0 && giftedPets.length === 0) return;

        sentGems = actualGems;
        sentPetsCount = giftedPets.length;

        const curUserGems = Math.max(0, Math.round(Number(ud.gems) || 0));
        const curUserInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
        const grantedPets = giftedPets.map((p, idx) =>
          sanitizePetForFirestore({
            ...p,
            id: `${p.id}-gw-${Date.now()}-${idx}`,
          })
        );
        const giftRap = giftedPets.reduce((acc, p) => acc + Math.max(0, Math.round(p.value || 0)), 0);

        const histEntry: TaxTreasuryHistoryItem = {
          id: `th-${Date.now()}`,
          action: 'giveaway',
          summary: `Giveaway to @${recipientName}: ${formatGems(actualGems)} Gems & ${giftedPets.length} pet(s)`,
          gemsDelta: -actualGems,
          petsCount: giftedPets.length,
          createdAtMs: Date.now(),
        };
        const curHist: TaxTreasuryHistoryItem[] = Array.isArray(td.history) ? td.history : [];

        tx.update(tRef, {
          gems: curTaxGems - actualGems,
          pets: remainingTaxPets,
          giveawaysCount: Math.max(0, Math.round(Number(td.giveawaysCount) || 0)) + 1,
          history: [histEntry, ...curHist].slice(0, 20),
          updatedAt: serverTimestamp(),
        });

        tx.update(uRef, {
          gems: curUserGems + actualGems,
          inventory: [...grantedPets, ...curUserInv].slice(0, 100),
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(collection(db, 'transactions')), {
          uid: targetUid,
          type: 'owner_grant',
          description: `99flip Tax Giveaway (${formatGems(actualGems)} Gems, ${giftedPets.length} pets)`,
          amount: actualGems + giftRap,
          status: 'Confirmed',
          createdAt: serverTimestamp(),
        });
      });

      if (announce && (sentGems > 0 || sentPetsCount > 0)) {
        await handleBroadcastChat(
          `GIVEAWAY WINNER: @${recipientName} won ${formatGems(sentGems)} Gems & ${sentPetsCount} pet(s) from the 99flip Tax Vault!`
        );
      }
      playSuccessChime();
      notify('Tax Giveaway Sent', `Delivered to @${recipientName}!`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'taxTreasury/main');
    }
  };

  const handleCreateTaxEvent = async (
    rawCode: string,
    eventTitle: string,
    gemAmount: number
  ) => {
    if (!isOwner || !user || !fbUser) return;
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    const amount = Math.max(0, Math.round(gemAmount));
    if (!code || amount <= 0) return;

    try {
      let funded = false;
      await runTransaction(db, async (tx) => {
        const tRef = doc(db, 'taxTreasury', 'main');
        const tSnap = await tx.get(tRef);
        if (!tSnap.exists()) return;
        const td = tSnap.data();
        const curTaxGems = Math.max(0, Math.round(Number(td.gems) || 0));
        if (curTaxGems < amount) return;

        const histEntry: TaxTreasuryHistoryItem = {
          id: `th-${Date.now()}`,
          action: 'event',
          summary: `Event "${eventTitle.slice(0, 40)}" · Code ${code} (${formatGems(amount)} Gems)`,
          gemsDelta: -amount,
          petsCount: 0,
          createdAtMs: Date.now(),
        };
        const curHist: TaxTreasuryHistoryItem[] = Array.isArray(td.history) ? td.history : [];

        tx.update(tRef, {
          gems: curTaxGems - amount,
          eventsCreated: Math.max(0, Math.round(Number(td.eventsCreated) || 0)) + 1,
          history: [histEntry, ...curHist].slice(0, 20),
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'promoCodes', code), {
          code,
          amount,
          active: true,
          createdAt: serverTimestamp(),
        });
        funded = true;
      });

      if (funded) {
        await handleBroadcastChat(
          `EVENT LIVE — ${eventTitle}: Redeem code ${code} in Rewards for ${formatGems(amount)} Gems (funded from Tax Vault)!`
        );
        playSuccessChime();
        notify('Tax Event Launched', `Code ${code} live for ${formatGems(amount)} Gems.`);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'taxTreasury/main');
    }
  };

  const handleDeleteRoom = async (roomId: string) => {
    if (!isOwner) return;
    try {
      await deleteDoc(doc(db, 'rooms', roomId));
      if (activeMatchRoomId === roomId) setActiveMatchRoomId(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `rooms/${roomId}`);
    }
  };

  const handleCreateCoinflip = async (payload: {
    pets: PetItem[];
    gemAmount: number;
    side: CoinSide;
  }): Promise<boolean> => {
    if (!user || !fbUser) {
      setAuthOpen(true);
      return false;
    }
    if (user.isBanned) {
      notify('Account Suspended', 'Banned accounts cannot create coinflips.');
      return false;
    }
    const cleanPets = payload.pets.map(sanitizePetForFirestore);
    const gemBet = Math.max(0, Math.round(payload.gemAmount));
    const wagerValue = Math.round(cleanPets.reduce((a, p) => a + p.value, 0) + gemBet);
    if (wagerValue <= 0) return false;

    const petIdsToLock = new Set(cleanPets.map((p) => p.id));
    const flipId = `cf-${Date.now()}-${Math.floor(Math.random() * 9999)}`;

    try {
      await runTransaction(db, async (tx) => {
        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const ud = uSnap.data();
        const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
        const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
        const remaining = curInv.filter((p) => !petIdsToLock.has(p.id));
        if (cleanPets.length > 0 && curInv.length - remaining.length !== cleanPets.length) {
          throw new Error('Selected pets are no longer in your vault.');
        }
        if (curGems < gemBet) throw new Error('Insufficient Gems balance.');

        tx.update(uRef, {
          gems: curGems - gemBet,
          inventory: remaining,
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'coinflips', flipId), {
          id: flipId,
          createdByUid: user.uid,
          status: 'waiting',
          creatorSide: payload.side,
          totalValue: wagerValue,
          seedCommitment: randomHex64(),
          clientSeed: `ps99cf-${Math.floor(Math.random() * 99999)}`,
          leftPlayer: {
            uid: user.uid,
            userId: user.robloxId,
            username: user.username,
            level: 0,
            rank: isOwner ? 'Owner' : 'Player',
            avatarUrl: user.avatarUrl || avatars[user.robloxId] || '',
            side: payload.side,
            wagerValue,
            pets: cleanPets,
            gemAmount: gemBet,
          },
          rightPlayer: null,
          winnerSide: null,
          winnerUid: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      setActiveCoinflipId(flipId);
      notify(
        'Coinflip Posted',
        `Waiting on ${payload.side} side for ${formatGems(wagerValue)}.`
      );
      return true;
    } catch (err) {
      notify('Cannot Create Coinflip', err instanceof Error ? err.message : 'Unable to post.');
      return false;
    }
  };

  const handleJoinCoinflip = async (
    game: CoinflipGame,
    payload: { pets: PetItem[]; gemAmount: number }
  ): Promise<boolean> => {
    if (!user || !fbUser) return false;
    if (user.isBanned) {
      notify('Account Suspended', 'Banned accounts cannot join coinflips.');
      return false;
    }
    const cleanPets = payload.pets.map(sanitizePetForFirestore);
    const gemBet = Math.max(0, Math.round(payload.gemAmount));
    const totalWager = Math.round(cleanPets.reduce((a, p) => a + p.value, 0) + gemBet);
    const petIdsToLock = new Set(cleanPets.map((p) => p.id));

    try {
      await runTransaction(db, async (tx) => {
        const fRef = doc(db, 'coinflips', game.id);
        const fSnap = await tx.get(fRef);
        if (!fSnap.exists()) throw new Error('Coinflip no longer exists.');
        const fd = fSnap.data();
        if (fd.status !== 'waiting') throw new Error('Coinflip already completed.');
        const isBotHostedForOwner = isOwner && isBotUid(fd.leftPlayer?.uid);
        if (fd.createdByUid === user.uid && !isBotHostedForOwner) {
          throw new Error('You cannot join your own flip.');
        }

        const target = Number(fd.leftPlayer?.wagerValue || 0);
        const minReq = Math.max(1, Math.floor(target * 0.9));
        const maxReq = Math.ceil(target * 1.1);
        if (totalWager < minReq || totalWager > maxReq) {
          throw new Error('Wager must be within ±10% of the posted flip.');
        }

        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const ud = uSnap.data();
        const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
        const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
        const remaining = curInv.filter((p) => !petIdsToLock.has(p.id));
        if (cleanPets.length > 0 && curInv.length - remaining.length !== cleanPets.length) {
          throw new Error('Selected pets are no longer in your vault.');
        }
        if (curGems < gemBet) throw new Error('Insufficient Gems balance.');

        const oppSide: CoinSide = fd.creatorSide === 'Ruby' ? 'Sapphire' : 'Ruby';
        const winnerSide: CoinSide = Math.random() < 0.5 ? 'Ruby' : 'Sapphire';
        const winnerUid =
          winnerSide === fd.creatorSide
            ? String(fd.leftPlayer?.uid || fd.createdByUid)
            : user.uid;

        tx.update(uRef, {
          gems: curGems - gemBet,
          inventory: remaining,
          updatedAt: serverTimestamp(),
        });

        tx.update(fRef, {
          status: 'completed',
          totalValue: Math.round(target + totalWager),
          rightPlayer: {
            uid: user.uid,
            userId: user.robloxId,
            username: user.username,
            level: 0,
            rank: isOwner ? 'Owner' : 'Player',
            avatarUrl: user.avatarUrl || avatars[user.robloxId] || '',
            side: oppSide,
            wagerValue: totalWager,
            pets: cleanPets,
            gemAmount: gemBet,
          },
          winnerSide,
          winnerUid,
          updatedAt: serverTimestamp(),
        });
      });

      setActiveCoinflipId(game.id);
      return true;
    } catch (err) {
      notify('Cannot Join Coinflip', err instanceof Error ? err.message : 'Unable to join.');
      return false;
    }
  };

  const handleCancelCoinflip = async (game: CoinflipGame) => {
    if (!user || !fbUser) return;
    try {
      await runTransaction(db, async (tx) => {
        const fRef = doc(db, 'coinflips', game.id);
        const fSnap = await tx.get(fRef);
        if (!fSnap.exists()) return;
        const fd = fSnap.data();
        if (fd.status !== 'waiting' || fd.createdByUid !== user.uid) {
          throw new Error('Coinflip can no longer be canceled.');
        }

        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (uSnap.exists()) {
          const ud = uSnap.data();
          const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
          const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
          const lp = fd.leftPlayer;
          const refundPets: PetItem[] = Array.isArray(lp?.pets)
            ? lp.pets.map(sanitizePetForFirestore)
            : [];
          const refundGems = Math.max(0, Math.round(Number(lp?.gemAmount) || 0));

          tx.update(uRef, {
            gems: curGems + refundGems,
            inventory: [...refundPets, ...curInv].slice(0, 100),
            updatedAt: serverTimestamp(),
          });
        }

        tx.delete(fRef);
      });
      if (activeCoinflipId === game.id) setActiveCoinflipId(null);
      notify('Coinflip Canceled', 'Your wagered Pets & Gems were returned.');
    } catch (err) {
      notify('Cannot Cancel', err instanceof Error ? err.message : 'Unable to cancel flip.');
    }
  };

  const handleJoinJackpot = async (payload: {
    pets: PetItem[];
    gemAmount: number;
  }): Promise<boolean> => {
    if (!user || !fbUser) {
      setAuthOpen(true);
      return false;
    }
    if (user.isBanned) {
      notify('Account Suspended', 'Banned accounts cannot enter jackpot rounds.');
      return false;
    }
    const cleanPets = payload.pets.map(sanitizePetForFirestore);
    const gemBet = Math.max(0, Math.round(payload.gemAmount));
    const totalWager = Math.round(cleanPets.reduce((a, p) => a + p.value, 0) + gemBet);
    if (totalWager <= 0) return false;

    const petIdsToLock = new Set(cleanPets.map((p) => p.id));
    const existingRoundId = activeJackpot?.id;
    const roundId = existingRoundId || `jp-${Date.now()}-${Math.floor(Math.random() * 9999)}`;

    try {
      await runTransaction(db, async (tx) => {
        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const ud = uSnap.data();
        const curGems = Math.max(0, Math.round(Number(ud.gems) || 0));
        const curInv: PetItem[] = Array.isArray(ud.inventory) ? ud.inventory : [];
        const remaining = curInv.filter((p) => !petIdsToLock.has(p.id));
        if (cleanPets.length > 0 && curInv.length - remaining.length !== cleanPets.length) {
          throw new Error('Selected pets are no longer in your vault.');
        }
        if (curGems < gemBet) throw new Error('Insufficient Gems balance.');

        const jRef = doc(db, 'jackpots', roundId);
        const jSnap = existingRoundId ? await tx.get(jRef) : null;

        if (jSnap && jSnap.exists() && jSnap.data().status === 'waiting') {
          const jd = jSnap.data();
          const curEntries: JackpotEntry[] = Array.isArray(jd.entries) ? jd.entries : [];
          if (curEntries.length >= 50) throw new Error('Current Jackpot pot is full.');

          const existingUserEntry = curEntries.find((e) => e.uid === user.uid);
          const color =
            existingUserEntry?.color ||
            JACKPOT_COLORS[new Set(curEntries.map((e) => e.uid)).size % JACKPOT_COLORS.length];

          const newEntry: JackpotEntry = {
            uid: user.uid,
            userId: user.robloxId,
            username: user.username,
            avatarUrl: user.avatarUrl || avatars[user.robloxId] || '',
            color,
            wagerValue: totalWager,
            pets: cleanPets,
            gemAmount: gemBet,
          };

          const nextEntries = [...curEntries, newEntry];
          const uniqueUids = new Set(nextEntries.map((e) => e.uid));
          const curEndsAtMs = Number(jd.endsAtMs || 0);
          const nextEndsAtMs =
            uniqueUids.size >= 2 && curEndsAtMs === 0 ? Math.round(Date.now() + 20000) : curEndsAtMs;

          tx.update(uRef, {
            gems: curGems - gemBet,
            inventory: remaining,
            updatedAt: serverTimestamp(),
          });

          tx.update(jRef, {
            entries: nextEntries,
            totalValue: Math.round(Number(jd.totalValue || 0) + totalWager),
            endsAtMs: nextEndsAtMs,
            updatedAt: serverTimestamp(),
          });
        } else {
          const fallbackRoundId = `jp-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
          const newEntry: JackpotEntry = {
            uid: user.uid,
            userId: user.robloxId,
            username: user.username,
            avatarUrl: user.avatarUrl || avatars[user.robloxId] || '',
            color: JACKPOT_COLORS[0],
            wagerValue: totalWager,
            pets: cleanPets,
            gemAmount: gemBet,
          };

          tx.update(uRef, {
            gems: curGems - gemBet,
            inventory: remaining,
            updatedAt: serverTimestamp(),
          });

          tx.set(doc(db, 'jackpots', fallbackRoundId), {
            id: fallbackRoundId,
            status: 'waiting',
            totalValue: totalWager,
            endsAtMs: 0,
            seedCommitment: randomHex64(),
            entries: [newEntry],
            winnerUid: null,
            winnerUsername: null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      });

      notify('Entered Jackpot Pot', `Added ${formatGems(totalWager)} to the live vault pot!`);
      return true;
    } catch (err) {
      notify('Cannot Join Pot', err instanceof Error ? err.message : 'Unable to join Jackpot.');
      return false;
    }
  };

  const handleFinalizeJackpot = async (round: JackpotRound) => {
    if (!fbUser) return;
    try {
      await runTransaction(db, async (tx) => {
        const jRef = doc(db, 'jackpots', round.id);
        const jSnap = await tx.get(jRef);
        if (!jSnap.exists()) return;
        const jd = jSnap.data();
        if (jd.status !== 'waiting') return;
        const entries: JackpotEntry[] = Array.isArray(jd.entries) ? jd.entries : [];
        if (entries.length < 2) return;

        const winner = pickWeightedJackpotWinner(entries);

        tx.update(jRef, {
          status: 'completed',
          winnerUid: winner.uid,
          winnerUsername: winner.username,
          updatedAt: serverTimestamp(),
        });
      });
    } catch (err) {
      console.error('Jackpot finalize error:', err);
    }
  };

  const handleAddPromoCode = async (code: string, amount: number) => {
    if (!isOwner) return;
    try {
      await setDoc(doc(db, 'promoCodes', code), {
        code,
        amount: Math.round(amount),
        active: true,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `promoCodes/${code}`);
    }
  };

  const handleRedeemCode = async (
    rawCode: string
  ): Promise<{ ok: boolean; message: string }> => {
    if (!user || !fbUser) {
      setAuthOpen(true);
      return { ok: false, message: 'Please sign in first to redeem promo codes.' };
    }
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!code) return { ok: false, message: 'Enter a valid promo code.' };

    try {
      const promoSnap = await getDoc(doc(db, 'promoCodes', code));
      if (!promoSnap.exists() || !promoSnap.data().active) {
        return { ok: false, message: 'Invalid or expired promo code.' };
      }

      const redemptionId = `${user.uid}_${code}`;
      const redRef = doc(db, 'promoRedemptions', redemptionId);
      const redSnap = await getDoc(redRef);
      if (redSnap.exists()) {
        return { ok: false, message: 'You already redeemed this promo code.' };
      }

      const reward = Math.round(Number(promoSnap.data().amount) || 0);
      await runTransaction(db, async (tx) => {
        const uRef = doc(db, 'users', user.uid);
        const uSnap = await tx.get(uRef);
        if (!uSnap.exists()) return;
        const curGems = Math.max(0, Math.round(Number(uSnap.data().gems) || 0));

        tx.set(redRef, {
          uid: user.uid,
          code,
          createdAt: serverTimestamp(),
        });
        tx.update(uRef, {
          gems: curGems + reward,
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(collection(db, 'transactions')), {
          uid: user.uid,
          type: 'promo',
          description: `Promo Code "${code}" Redeemed`,
          amount: reward,
          status: 'Confirmed',
          createdAt: serverTimestamp(),
        });
      });

      playSuccessChime();
      triggerCelebration();
      return { ok: true, message: `Claimed +${formatGems(reward)} Gems!` };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to redeem promo code.',
      };
    }
  };

  const handleNavigatePage = (page: ActivePage, duelMode?: DiceDuelMode) => {
    if (page === 'dice-duels') {
      setDiceModeFilter(duelMode || 'all');
    }
    if (page === 'profile') {
      setProfilePageTarget(user);
    }
    setActivePage(page);
  };

  const handleFullLogout = () => {
    signOut(auth).catch(() => {});
    fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: buildDiscordHeaders(),
    }).catch(() => {});
    clearDiscordSessionToken();
    setDiscordSession(null);
    logoutRobloxSession().catch(() => {});
    clearRobloxSessionToken();
    setRobloxSession(null);
    setUser(null);
    setUserTrades([]);
    setTransactions([]);
    setProfilePageTarget(null);
    if (activePage === 'owner-panel' || activePage === 'profile') {
      setActivePage('home');
    }
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden flex flex-col bg-[#090c14] text-slate-100">
      <AmbientBackdrop />
      <CelebrationBurst triggerKey={celebrationTrigger} />

      {/* Top Bar */}
      <Navbar
        activePage={activePage}
        user={user}
        isOwner={canAccessPanel}
        staffPanelLabel={isOwner ? 'Owner Panel' : 'Staff Panel'}
        petRapTotal={petRapTotal}
        petCount={inventory.length}
        avatars={avatars}
        notifications={notifications}
        showHolidayLights={siteConfig.showHolidayLights}
        sfxMuted={sfxMuted}
        chatOpen={chatOpen}
        onToggleSfx={handleToggleSfx}
        onToggleDesktopChat={() => setChatOpen((s) => !s)}
        onToggleMobileChat={() => setMobileChatOpen((s) => !s)}
        onNavigate={handleNavigatePage}
        onOpenWallet={() => setWalletOpen(true)}
        onOpenProfileModal={() => setInspectedProfile(user)}
        onOpenFullProfile={() => {
          setProfilePageTarget(user);
          setActivePage('profile');
        }}
        onOpenTransactions={() => setTransactionsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenOwnerPanel={() => setActivePage('owner-panel')}
        onOpenDiscordInfo={() => setDiscordOpen(true)}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleFullLogout}
        onMarkAllRead={() =>
          setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))
        }
      />

      {user?.isBanned && (
        <div className="relative z-30 shrink-0 bg-rose-600/20 border-b border-rose-500/40 px-4 py-2 text-center text-xs font-semibold text-rose-200">
          Your 99flip account is suspended
          {user.banReason ? `: ${user.banReason}` : '.'}
        </div>
      )}

      {toastMsg && (
        <div className="fixed bottom-16 md:bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#0e1424]/95 backdrop-blur-md border border-emerald-500/50 text-xs font-semibold text-white shadow-2xl">
          {toastMsg}
        </div>
      )}

      {/* Main Content + Right Live Chat */}
      <div className="relative z-10 flex-1 min-h-0 flex overflow-hidden">
        {/* Scrollable Center Viewport */}
        <main className="flex-1 min-w-0 overflow-y-auto bg-transparent">
          {activePage === 'home' && (
            <HomeView
              user={user}
              isOwner={isOwner}
              petRapTotal={petRapTotal}
              avatars={avatars}
              rooms={visibleRooms}
              coinflips={visibleCoinflips}
              activeJackpot={visibleActiveJackpot}
              liveRapPets={liveRapPets}
              rapSource={rapSource}
              onNavigate={handleNavigatePage}
              onOpenProfile={() => {
                setProfilePageTarget(user);
                setActivePage('profile');
              }}
              onOpenAuth={() => setAuthOpen(true)}
              onOpenDeposit={() => setDepositOpen(true)}
              onOpenDiscordInfo={() => setDiscordOpen(true)}
              onOpenRules={() => setRulesOpen(true)}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}

          {activePage === 'dice-duels' && (
            <DiceDuelsView
              rooms={visibleRooms}
              currentUid={user?.uid}
              avatars={avatars}
              initialModeFilter={diceModeFilter}
              onCreateRoom={(duelMode) =>
                fbUser
                  ? setWagerModal({ mode: 'create-duel', duelMode })
                  : setAuthOpen(true)
              }
              onJoinRoom={handleOpenJoinDuel}
              onCancelRoom={handleCancelDuel}
              onViewRoom={(room) => setActiveMatchRoomId(room.id)}
              onOpenFairness={() => setActivePage('fairness')}
            />
          )}

          {activePage === 'coinflip' && (
            <CoinflipView
              games={visibleCoinflips}
              currentUid={user?.uid}
              avatars={avatars}
              onCreateGame={() =>
                fbUser ? setWagerModal({ mode: 'create-coinflip' }) : setAuthOpen(true)
              }
              onJoinGame={(game) =>
                fbUser ? setWagerModal({ mode: 'join-coinflip', game }) : setAuthOpen(true)
              }
              onCancelGame={handleCancelCoinflip}
              onViewGame={(game) => setActiveCoinflipId(game.id)}
            />
          )}

          {activePage === 'jackpot' && (
            <JackpotView
              activeRound={visibleActiveJackpot}
              recentRounds={recentJackpots}
              user={user}
              avatars={avatars}
              onJoinPot={() =>
                fbUser ? setWagerModal({ mode: 'join-jackpot' }) : setAuthOpen(true)
              }
              onFinalizeRound={handleFinalizeJackpot}
              onCelebrate={triggerCelebration}
            />
          )}

          {activePage === 'wager-race' && (
            <WagerRaceView
              leaderboard={leaderboard}
              avatars={avatars}
              fbSignedIn={Boolean(fbUser)}
              onOpenAuth={() => setAuthOpen(true)}
            />
          )}

          {activePage === 'fairness' && <FairnessView />}

          {activePage === 'rewards' && <RewardsView onRedeemCode={handleRedeemCode} />}

          {activePage === 'profile' && (
            <ProfileFullView
              profile={profilePageTarget || user}
              isOwnProfile={!profilePageTarget || profilePageTarget.uid === user?.uid}
              petRapTotal={petRapTotal}
              completedMatches={visibleCompletedRooms}
              avatars={avatars}
              onBack={() => setActivePage('home')}
              onOpenWallet={() => setWalletOpen(true)}
              onOpenAuth={() => setAuthOpen(true)}
              onViewMatch={(room) => setActiveMatchRoomId(room.id)}
              onLogout={handleFullLogout}
            />
          )}

          {activePage === 'owner-panel' && user && canAccessPanel && (
            <OwnerPanelView
              user={user}
              isCallerOwner={isOwner}
              callerEmail={fbUser?.email || null}
              fbSignedIn={Boolean(fbUser)}
              petRapTotal={petRapTotal}
              liveRapPets={liveRapPets}
              rapSource={rapSource}
              rooms={rooms}
              coinflips={coinflips}
              activeJackpot={activeJackpot}
              allUsers={mergedDirectoryUsers}
              allTrades={[
                ...allTrades,
                ...discordTickets.filter(
                  (dt) => !allTrades.some((at) => at.id === dt.id)
                ),
              ]}
              siteConfig={siteConfig}
              taxTreasury={taxTreasury}
              getFirebaseToken={async () => (fbUser ? fbUser.getIdToken() : null)}
              getAuthHeaders={() => buildAuthHeaders()}
              onUpdateSiteConfig={handleUpdateSiteConfig}
              onProcessTrade={handleProcessTradeByOwner}
              onAdjustUserGems={handleAdjustUserGemsByOwner}
              onSpawnPetForUser={handleSpawnPetForUser}
              onRemoveUserPet={handleRemoveUserPet}
              onUpdateUserRolePermissions={handleUpdateUserRolePermissions}
              onMuteUser={handleMuteUser}
              onBanUser={handleBanUser}
              onWarnUser={handleWarnUser}
              onTakeTaxToOwner={handleTakeTaxToOwner}
              onGiveawayFromTax={handleGiveawayFromTax}
              onCreateTaxEvent={handleCreateTaxEvent}
              onBroadcastChat={handleBroadcastChat}
              onClearChat={handleClearChat}
              onDeleteRoom={handleDeleteRoom}
              onAddPromoCode={handleAddPromoCode}
              onPostTestBotMatch={handlePostTestBotMatch}
              onClearTestBotMatches={handleClearTestBotMatches}
              onJoinBotDiceRoom={handleOpenJoinDuel}
              onJoinBotCoinflip={(game) =>
                fbUser ? setWagerModal({ mode: 'join-coinflip', game }) : setAuthOpen(true)
              }
              onOpenJackpotTab={() => setActivePage('jackpot')}
              rainPool={rainPool}
              onStartRain={handleStartRain}
              onStopRain={handleStopRain}
            />
          )}
        </main>

        {/* Right Live Chat Sidebar (Desktop) */}
        {chatOpen && (
          <div className="hidden lg:flex h-full">
            <LiveChatSidebar
              messages={combinedChatMessages}
              user={user}
              avatars={avatars}
              rainPool={rainPool}
              joiningRain={joiningRain}
              onJoinRain={handleJoinRain}
              onSendMessage={handleSendChat}
              onInspectPlayer={handleInspectPlayer}
              onOpenRules={() => setRulesOpen(true)}
              onOpenAuth={() => setAuthOpen(true)}
            />
          </div>
        )}
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden relative z-30 shrink-0 h-12 bg-[#141824]/95 backdrop-blur-md border-t border-white/[0.06] flex items-center justify-around px-1"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activePage === item.id;
          return (
            <button
              key={`mob-${item.id}`}
              type="button"
              onClick={() => {
                playClick();
                handleNavigatePage(item.id);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 px-2 py-1 rounded-lg text-[10px] font-semibold transition-colors cursor-pointer ${
                active ? 'text-emerald-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile / Tablet Live Chat Slide-over Drawer (root z-50 above header & mobile bar) */}
      {mobileChatOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-xs">
          <div
            className="flex-1"
            onClick={() => setMobileChatOpen(false)}
            aria-hidden="true"
          />
          <div className="h-full max-w-full shadow-2xl">
            <LiveChatSidebar
              messages={combinedChatMessages}
              user={user}
              avatars={avatars}
              rainPool={rainPool}
              joiningRain={joiningRain}
              onJoinRain={handleJoinRain}
              onSendMessage={handleSendChat}
              onInspectPlayer={handleInspectPlayer}
              onOpenRules={() => setRulesOpen(true)}
              onOpenAuth={() => {
                setMobileChatOpen(false);
                setAuthOpen(true);
              }}
              onCloseDrawer={() => setMobileChatOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Modals */}
      <WalletModal
        open={walletOpen}
        onClose={() => setWalletOpen(false)}
        inventory={inventory}
        gemsAvailable={user?.gems || 0}
        selectedIds={selectedPetIds}
        activeTrades={userTrades}
        onToggleSelect={(id) =>
          setSelectedPetIds((prev) =>
            prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
          )
        }
        onSelectAll={() =>
          setSelectedPetIds((prev) =>
            prev.length === inventory.length ? [] : inventory.map((p) => p.id)
          )
        }
        onOpenDeposit={() => {
          setWalletOpen(false);
          setDepositOpen(true);
        }}
        onOpenWithdraw={() => {
          setWalletOpen(false);
          setWithdrawOpen(true);
        }}
      />

      <DepositModal
        open={depositOpen}
        onClose={() => setDepositOpen(false)}
        siteConfig={siteConfig}
        robloxUsername={user?.robloxUsername || ''}
        discordId={user?.discordId || discordSession?.discordUser?.id}
        discordUsername={user?.discordUsername || discordSession?.discordUser?.username}
        discordGuildJoined={
          user?.discordGuildJoined ||
          discordSession?.guildJoinStatus === 'joined' ||
          discordSession?.guildJoinStatus === 'already_member'
        }
        discordGuildJoinError={discordSession?.guildJoinError}
        liveRapPets={liveRapPets}
        userTrades={userTrades}
        onVerifyDiscord={handleDiscordSignIn}
        onDiscordSessionConnected={applyConnectedDiscordPayload}
        onRetryGuildJoin={handleRetryDiscordJoin}
        onCreateDepositRequest={handleCreateDepositRequest}
        onCancelTrade={handleCancelTrade}
      />

      <WithdrawModal
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        siteConfig={siteConfig}
        gemsAvailable={user?.gems || 0}
        selectedPets={inventory.filter((p) => selectedPetIds.includes(p.id))}
        onWithdrawGems={handleWithdrawGems}
        onWithdrawPets={handleWithdrawPets}
      />

      <ProfileModal
        open={Boolean(inspectedProfile)}
        onClose={() => setInspectedProfile(null)}
        profile={inspectedProfile}
        completedMatches={visibleCompletedRooms}
        avatars={avatars}
        onViewMatch={(room) => setActiveMatchRoomId(room.id)}
        onOpenFullProfile={() => {
          if (inspectedProfile) {
            setProfilePageTarget(inspectedProfile);
            setInspectedProfile(null);
            setActivePage('profile');
          }
        }}
      />

      <DiceMatchModal
        open={Boolean(activeMatchRoom)}
        onClose={() => setActiveMatchRoomId(null)}
        room={activeMatchRoom}
        currentUid={user?.uid}
        isOwner={isOwner}
        avatars={avatars}
        onAdvanceAutoRound={handleAdvanceAutoRound}
        onCelebrate={triggerCelebration}
      />

      <CoinflipMatchModal
        open={Boolean(activeCoinflip)}
        onClose={() => setActiveCoinflipId(null)}
        game={activeCoinflip}
        currentUid={user?.uid}
        avatars={avatars}
        onCelebrate={triggerCelebration}
      />

      <PvPWagerModal
        open={Boolean(wagerModal)}
        onClose={() => setWagerModal(null)}
        title={
          wagerModal?.mode === 'create-duel'
            ? 'Create PvP Dice Duel'
            : wagerModal?.mode === 'join-duel'
              ? wagerModal.room.mode === 'color'
                ? 'Join Color Dice Duel'
                : 'Join Classic Dice Duel'
              : wagerModal?.mode === 'create-coinflip'
                ? 'Create PvP Coinflip'
                : wagerModal?.mode === 'join-coinflip'
                  ? 'Join PvP Coinflip'
                  : 'Join Jackpot Vault Pot'
        }
        subtitle={
          wagerModal?.mode === 'join-duel' || wagerModal?.mode === 'join-coinflip'
            ? 'Match the opponent wager (±10%) with PS99 Pets and/or Gems. Rounds roll automatically!'
            : wagerModal?.mode === 'join-jackpot'
              ? 'Deposit PS99 Pets and/or Gems into the live multi-player PvP pot (5% tax).'
              : 'Wager PS99 Pets and/or Gems — 100% PvP (5% fee goes to Owner Tax Vault).'
        }
        submitLabel={
          wagerModal?.mode === 'create-duel'
            ? 'Post Duel Room'
            : wagerModal?.mode === 'join-duel'
              ? 'Join & Auto-Roll'
              : wagerModal?.mode === 'create-coinflip'
                ? 'Post Coinflip'
                : wagerModal?.mode === 'join-coinflip'
                  ? 'Join & Flip Coin'
                  : 'Deposit Into Pot'
        }
        inventory={inventory}
        gemsAvailable={user?.gems || 0}
        showMatchTarget={wagerModal?.mode === 'create-duel'}
        initialDuelMode={wagerModal?.mode === 'create-duel' ? wagerModal.duelMode : 'classic'}
        duelModeForJoin={wagerModal?.mode === 'join-duel' ? (wagerModal.room.mode || 'classic') : undefined}
        takenDiceColors={
          wagerModal?.mode === 'join-duel' && wagerModal.room.mode === 'color'
            ? wagerModal.room.leftPlayer.colors
            : []
        }
        showSideSelector={wagerModal?.mode === 'create-coinflip'}
        lockedSide={
          wagerModal?.mode === 'join-coinflip'
            ? wagerModal.game.creatorSide === 'Ruby'
              ? 'Sapphire'
              : 'Ruby'
            : undefined
        }
        requiredWager={
          wagerModal?.mode === 'join-duel'
            ? wagerModal.room.leftPlayer.wagerValue
            : wagerModal?.mode === 'join-coinflip'
              ? wagerModal.game.leftPlayer.wagerValue
              : undefined
        }
        onOpenDeposit={() => setDepositOpen(true)}
        onSubmit={async (payload) => {
          if (!wagerModal) return false;
          if (wagerModal.mode === 'create-duel') {
            return handleCreateDuel(payload);
          } else if (wagerModal.mode === 'join-duel') {
            return handleJoinDuel(wagerModal.room, payload);
          } else if (wagerModal.mode === 'create-coinflip') {
            return handleCreateCoinflip(payload);
          } else if (wagerModal.mode === 'join-coinflip') {
            return handleJoinCoinflip(wagerModal.game, payload);
          } else if (wagerModal.mode === 'join-jackpot') {
            return handleJoinJackpot(payload);
          }
          return false;
        }}
      />

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        isSignedIn={Boolean(fbUser || discordSession?.connected || robloxSession?.connected)}
        fbSignedIn={Boolean(fbUser)}
        firebaseEmail={fbUser?.email}
        discordUsername={user?.discordUsername || discordSession?.discordUser?.username}
        discordAvatarUrl={user?.discordAvatarUrl || discordSession?.discordUser?.avatarUrl}
        discordGuildJoined={
          user?.discordGuildJoined ||
          discordSession?.guildJoinStatus === 'joined' ||
          discordSession?.guildJoinStatus === 'already_member'
        }
        discordGuildJoinStatus={discordSession?.guildJoinStatus}
        discordGuildJoinError={discordSession?.guildJoinError}
        robloxId={user?.robloxId || robloxSession?.robloxUser?.id}
        robloxUsername={user?.robloxUsername || robloxSession?.robloxUser?.username}
        isRobloxVerified={Boolean(user?.isVerified)}
        verificationMethod={user?.verificationMethod}
        onGoogleSignIn={handleGoogleSignIn}
        onDiscordSignIn={handleDiscordSignIn}
        onDiscordSessionConnected={applyConnectedDiscordPayload}
        onRobloxBioSignIn={handleRobloxBioSignIn}
        onRetryGuildJoin={handleRetryDiscordJoin}
        onLinkRoblox={handleLinkRoblox}
      />

      <TransactionHistoryModal
        open={transactionsOpen}
        onClose={() => setTransactionsOpen(false)}
        transactions={transactions}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        isOwner={isOwner}
        showHolidayLights={siteConfig.showHolidayLights}
        onToggleHolidayLights={() =>
          handleUpdateSiteConfig({
            ...siteConfig,
            showHolidayLights: !siteConfig.showHolidayLights,
          })
        }
        chatOpen={chatOpen}
        onToggleChat={() => setChatOpen((s) => !s)}
      />

      <ChatRulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} />

      <DiscordModal
        open={discordOpen}
        onClose={() => setDiscordOpen(false)}
        discordUsername={user?.discordUsername || discordSession?.discordUser?.username}
        discordGuildJoined={
          user?.discordGuildJoined ||
          discordSession?.guildJoinStatus === 'joined' ||
          discordSession?.guildJoinStatus === 'already_member'
        }
        onVerifyDiscord={handleDiscordSignIn}
      />
    </div>
  );
}
