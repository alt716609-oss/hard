import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import {
  ROBLOX_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  consumePendingClaim,
  consumePendingClaimByProof,
  createDiscordSessionToken,
  createOAuthState,
  createPendingClaim,
  createRobloxChallengeToken,
  createRobloxSessionToken,
  deleteDiscordSession,
  deleteRobloxSession,
  getDiscordSession,
  getRedirectUri,
  getRobloxSession,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  resolveRequestOrigin,
  saveDiscordSession,
  saveRobloxSession,
  verifyRobloxChallengeToken,
} from './server/oauthHelpers.ts';
import { verifyFirebaseBearerToken } from './server/firebaseJwt.ts';
import {
  adjustStoredUserGems,
  applyTradeStatusChange,
  findStoredUserByUid,
  getBotSettings,
  getDiscordProfile,
  getRobloxProfile,
  getTradeTicket,
  listAllStoredUsers,
  listAllTicketTrades,
  listDiscordTransactions,
  listRobloxTransactions,
  listTradesForDiscord,
  listTradesForRoblox,
  markTradeSettledInFirebase,
  modifyStoredUserInventory,
  sanitizeStoredPet,
  updateBotSettings,
  updateStoredUserFields,
  upsertDiscordProfile,
  upsertRegisteredUserSnapshot,
  upsertRobloxProfile,
  type DiscordTicketTrade,
  type StoredUserPermissions,
  type StoredUserRole,
  type StoredUserWarning,
} from './server/discordStore.ts';
import {
  addDiscordUserToGuild,
  createDepositTicketChannel,
  getDiscordBotStatus,
  initDiscordBot,
  sendDiscordWarningDM,
  syncTicketStatusToDiscord,
} from './server/discordBot.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OWNER_EMAILS = ['nadirgamer119@gmail.com', 'nadireditor85@gmail.com'] as const;
const OWNER_ROBLOX_USERNAME = 'littlechimp_og';

function readCleanEnv(name: string): string {
  const raw = (process.env[name] || '').trim();
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

function isOwnerEmailServer(email?: string | null, emailVerified?: boolean): boolean {
  if (!email || !emailVerified) return false;
  return OWNER_EMAILS.includes(email.trim().toLowerCase() as (typeof OWNER_EMAILS)[number]);
}

function defaultPermissionsForRoleServer(role: StoredUserRole): StoredUserPermissions {
  if (role === 'Owner' || role === 'Admin') {
    return {
      canMute: true,
      canWarn: true,
      canBan: true,
      canManageInventory: true,
      canManageTrades: true,
      canManageRoles: true,
      canAccessOwnerPanel: true,
    };
  }
  if (role === 'Moderator') {
    return {
      canMute: true,
      canWarn: true,
      canBan: true,
      canManageInventory: false,
      canManageTrades: false,
      canManageRoles: false,
      canAccessOwnerPanel: true,
    };
  }
  if (role === 'Helper') {
    return {
      canMute: true,
      canWarn: true,
      canBan: false,
      canManageInventory: false,
      canManageTrades: false,
      canManageRoles: false,
      canAccessOwnerPanel: true,
    };
  }
  return {
    canMute: false,
    canWarn: false,
    canBan: false,
    canManageInventory: false,
    canManageTrades: false,
    canManageRoles: false,
    canAccessOwnerPanel: false,
  };
}

function normalizeRoleServer(raw: unknown): StoredUserRole {
  if (
    raw === 'Owner' ||
    raw === 'Admin' ||
    raw === 'Moderator' ||
    raw === 'Helper' ||
    raw === 'VIP' ||
    raw === 'Player'
  ) {
    return raw;
  }
  return 'Player';
}

function userHasCapabilityServer(
  role: StoredUserRole,
  perms: StoredUserPermissions | undefined,
  cap: keyof StoredUserPermissions
): boolean {
  if (role === 'Owner') return true;
  if (perms && typeof perms[cap] === 'boolean') return Boolean(perms[cap]);
  return Boolean(defaultPermissionsForRoleServer(role)[cap]);
}

const isAiStudioContainer = Boolean(
  process.env['APP_URL'] && /^https:\/\/ais-(dev|pre)-/i.test(process.env['APP_URL'])
);
const PORT = isAiStudioContainer ? 3000 : Number(process.env['PORT'] || 3000) || 3000;
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

function isHttpsRequest(req: express.Request): boolean {
  return Boolean(req.secure || resolveRequestOrigin(req).startsWith('https://'));
}

function getBaseCookieOptions(req: express.Request) {
  const isHttps = isHttpsRequest(req);
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    path: '/',
  };
}

function getStateCookieOptions(req: express.Request) {
  const isHttps = isHttpsRequest(req);
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? 'none' : 'lax') as 'none' | 'lax',
    path: '/auth/callback',
  };
}

const VALID_DISCORD_SID_RE =
  /^(?:[a-f0-9]{32,128}|dsess\.[a-zA-Z0-9_-]{8,128}\.[a-zA-Z0-9_-]{8,2048}\.[a-zA-Z0-9_-]{8,128})$/i;

function getDiscordSessionId(req: express.Request): string | undefined {
  const cookieSid = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieSid === 'string' && VALID_DISCORD_SID_RE.test(cookieSid)) {
    return cookieSid;
  }
  const headerSid = req.headers['x-discord-session'];
  if (typeof headerSid === 'string' && VALID_DISCORD_SID_RE.test(headerSid.trim())) {
    return headerSid.trim();
  }
  return undefined;
}


const VALID_ROBLOX_SID_RE =
  /^(?:[a-f0-9]{32,128}|rsess\.[a-zA-Z0-9_-]{8,128}\.[a-zA-Z0-9_-]{8,2048}\.[a-zA-Z0-9_-]{8,128})$/i;

function getRobloxSessionId(req: express.Request): string | undefined {
  const cookieSid = req.cookies?.[ROBLOX_SESSION_COOKIE_NAME];
  if (typeof cookieSid === 'string' && VALID_ROBLOX_SID_RE.test(cookieSid)) {
    return cookieSid;
  }
  const headerSid = req.headers['x-roblox-session'];
  if (typeof headerSid === 'string' && VALID_ROBLOX_SID_RE.test(headerSid.trim())) {
    return headerSid.trim();
  }
  return undefined;
}

interface ChallengeRecord {
  userId: number;
  username: string;
  displayName: string;
  avatarUrl: string;
  code: string;
  createdAt: number;
}

interface Ps99RapPet {
  id: string;
  name: string;
  rarity: 'Titanic' | 'Huge' | 'Exclusive';
  value: number;
  variant: 'Normal' | 'Golden' | 'Rainbow' | 'Shiny';
  imageUrl: string;
}

const verificationChallenges = new Map<number, ChallengeRecord>();
const avatarCache = new Map<number, { url: string; cachedAt: number }>();
const lookupCache = new Map<
  string,
  {
    user: {
      id: number;
      name: string;
      displayName: string;
      hasVerifiedBadge: boolean;
      created: string | null;
      isBanned: boolean;
      avatarUrl: string | null;
    };
    cachedAt: number;
  }
>();
const imageCache = new Map<string, { buffer: Buffer; contentType: string; cachedAt: number }>();
let rapCache: { pets: Ps99RapPet[]; updatedAt: number; source: 'biggames' | 'fallback' } | null = null;

const CODE_WORDS = [
  'crystal',
  'titanic',
  'emerald',
  'sapphire',
  'galaxy',
  'dragon',
  'jaguar',
  'frost',
  'lucky',
  'diamond',
];

function generateChallengeCode(): string {
  const word = CODE_WORDS[Math.floor(Math.random() * CODE_WORDS.length)];
  const num = crypto.randomInt(1000, 9999);
  return `99flip-${word}-${num}`;
}

function extractAssetId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/(\d{5,15})/);
  return match ? match[1] : null;
}

async function fetchJsonWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 10000
): Promise<{ ok: boolean; status: number; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': '99flip-Web/1.0',
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function getRobloxAvatarUrl(userId: number): Promise<string | null> {
  const cached = avatarCache.get(userId);
  if (cached && Date.now() - cached.cachedAt < 1000 * 60 * 30) {
    return cached.url;
  }

  try {
    const thumbRes = await fetchJsonWithTimeout(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=false`
    );
    const url = thumbRes.data?.data?.[0]?.imageUrl;
    if (typeof url === 'string' && url.startsWith('http')) {
      avatarCache.set(userId, { url, cachedAt: Date.now() });
      return url;
    }
  } catch {
    // Client handles fallback
  }
  return null;
}

// 1. Proxy Big Games PS99 pet images cleanly on same-origin
app.get('/api/ps99/image/:assetId', async (req, res) => {
  const assetId = req.params.assetId;
  if (!/^\d{5,15}$/.test(assetId)) {
    res.status(400).send('Invalid asset ID');
    return;
  }

  const cached = imageCache.get(assetId);
  if (cached && Date.now() - cached.cachedAt < 1000 * 60 * 60 * 6) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(cached.buffer);
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const upstream = await fetch(`https://ps99.biggamesapi.io/image/${assetId}`, {
      signal: controller.signal,
      headers: { 'User-Agent': '99flip-Web/1.0' },
    });
    if (!upstream.ok) {
      res.status(404).send('Image not found');
      return;
    }
    const contentType = upstream.headers.get('content-type') || 'image/png';
    const arrayBuffer = await upstream.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    if (imageCache.size > 400) {
      const oldestKey = imageCache.keys().next().value;
      if (oldestKey) imageCache.delete(oldestKey);
    }
    imageCache.set(assetId, { buffer, contentType, cachedAt: Date.now() });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buffer);
  } catch {
    res.status(502).send('Failed to fetch pet image');
  } finally {
    clearTimeout(timer);
  }
});

// 2. Live PS99 RAP + Official Pet Thumbnails from Big Games APIs
app.get('/api/ps99/rap', async (_req, res) => {
  if (rapCache && Date.now() - rapCache.updatedAt < 1000 * 60 * 10) {
    res.json(rapCache);
    return;
  }

  try {
    const [rapRes, colRes] = await Promise.all([
      fetchJsonWithTimeout('https://biggamesapi.io/api/rap', {}, 10000),
      fetchJsonWithTimeout('https://ps99.biggamesapi.io/api/collection/Pets', {}, 10000),
    ]);

    const iconByName = new Map<string, string>();
    if (colRes.ok && Array.isArray(colRes.data?.data)) {
      for (const item of colRes.data.data) {
        const name = item?.configName || item?.configData?.name;
        const thumbId =
          extractAssetId(item?.configData?.thumbnail) ||
          extractAssetId(item?.configData?.icon) ||
          extractAssetId(item?.configData?.goldenThumbnail);
        if (typeof name === 'string' && thumbId) {
          iconByName.set(name.toLowerCase(), `/api/ps99/image/${thumbId}`);
        }
      }
    }

    if (rapRes.ok && Array.isArray(rapRes.data?.data)) {
      const seen = new Set<string>();
      const pets: Ps99RapPet[] = [];

      for (const entry of rapRes.data.data) {
        if (entry?.category !== 'Pet') continue;
        const rawName = entry?.configData?.id;
        const val = Number(entry?.value);
        if (typeof rawName !== 'string' || !Number.isFinite(val) || val <= 0) continue;

        const pt = entry.configData?.pt;
        const sh = Boolean(entry.configData?.sh);
        if (pt || sh) continue;

        const isTitanic = rawName.startsWith('Titanic ');
        const isHuge = rawName.startsWith('Huge ');
        if (!isTitanic && !isHuge) continue;
        if (seen.has(rawName)) continue;

        const imageUrl = iconByName.get(rawName.toLowerCase());
        if (!imageUrl) continue; // Only include pets with verified real Big Games artwork

        seen.add(rawName);
        pets.push({
          id: rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          name: rawName,
          rarity: isTitanic ? 'Titanic' : 'Huge',
          value: Math.round(val),
          variant: 'Normal',
          imageUrl,
        });
      }

      if (pets.length > 0) {
        pets.sort((a, b) => b.value - a.value);
        rapCache = {
          pets: pets.slice(0, 150),
          updatedAt: Date.now(),
          source: 'biggames',
        };
        res.json(rapCache);
        return;
      }
    }
  } catch {
    // Fall through to verified fallback
  }

  const fallbackPets: Ps99RapPet[] = [
    {
      id: 'huge-crowned-corgi',
      name: 'Huge Crowned Corgi',
      rarity: 'Huge',
      value: 89_200_000_000,
      variant: 'Normal',
      imageUrl: '/api/ps99/image/15281989661',
    },
  ];
  rapCache = { pets: fallbackPets, updatedAt: Date.now(), source: 'fallback' };
  res.json(rapCache);
});

// 3. Check whether server-side Roblox secrets are configured (booleans only)
app.get('/api/roblox/config-status', (_req, res) => {
  res.json({
    openCloudConfigured: Boolean(process.env.ROBLOX_OPEN_CLOUD_API_KEY?.trim()),
    cookieConfigured: Boolean(process.env.ROBLOX_COOKIE?.trim()),
  });
});

// 4. Lookup Roblox User by Username
app.post('/api/roblox/lookup', async (req, res) => {
  try {
    const rawUsername =
      typeof req.body?.username === 'string'
        ? req.body.username.trim().replace(/^@+/, '')
        : '';
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(rawUsername)) {
      res.status(400).json({
        error: 'Please enter a valid Roblox username (3–20 letters, numbers, or underscores).',
      });
      return;
    }

    const cacheKey = rawUsername.toLowerCase();
    const cachedLookup = lookupCache.get(cacheKey);
    if (cachedLookup && Date.now() - cachedLookup.cachedAt < 1000 * 60 * 5) {
      const code = generateChallengeCode();
      verificationChallenges.set(cachedLookup.user.id, {
        userId: cachedLookup.user.id,
        username: cachedLookup.user.name,
        displayName: cachedLookup.user.displayName,
        avatarUrl: cachedLookup.user.avatarUrl || '',
        code,
        createdAt: Date.now(),
      });
      const challengeToken = createRobloxChallengeToken({
        userId: cachedLookup.user.id,
        username: cachedLookup.user.name,
        displayName: cachedLookup.user.displayName,
        avatarUrl: cachedLookup.user.avatarUrl || '',
        code,
      });
      res.json({
        user: cachedLookup.user,
        challengeCode: code,
        challengeToken,
      });
      return;
    }

    let matched: {
      id: number;
      name: string;
      displayName?: string;
      hasVerifiedBadge?: boolean;
    } | null = null;
    let upstreamStatus = 0;

    try {
      const lookupRes = await fetchJsonWithTimeout('https://users.roblox.com/v1/usernames/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          usernames: [rawUsername],
          excludeBannedUsers: false,
        }),
      });
      upstreamStatus = lookupRes.status;
      if (lookupRes.ok && Array.isArray(lookupRes.data?.data) && lookupRes.data.data.length > 0) {
        matched = lookupRes.data.data[0];
      }
    } catch {
      upstreamStatus = 0;
    }

    // Fallback to Users Search endpoint if POST /usernames/users was rate-limited or failed
    if (!matched && (upstreamStatus === 0 || upstreamStatus === 429 || upstreamStatus >= 500)) {
      try {
        const searchRes = await fetchJsonWithTimeout(
          `https://users.roblox.com/v1/users/search?keyword=${encodeURIComponent(rawUsername)}&limit=10`
        );
        upstreamStatus = searchRes.status || upstreamStatus;
        if (searchRes.ok && Array.isArray(searchRes.data?.data)) {
          const exact = searchRes.data.data.find(
            (u: any) => typeof u?.name === 'string' && u.name.toLowerCase() === cacheKey
          );
          if (exact) {
            matched = exact;
          }
        }
      } catch {
        // Keep upstreamStatus as-is
      }
    }

    if (!matched) {
      if (upstreamStatus === 0 || upstreamStatus === 429 || upstreamStatus >= 500) {
        // Avoid 502/503/504 because reverse proxies intercept them with HTML pages
        res.status(500).json({
          error:
            upstreamStatus === 429
              ? 'Roblox API is temporarily rate-limited. Please wait a few seconds and try again.'
              : 'Unable to reach Roblox Users API right now. Please try again in a few seconds.',
        });
        return;
      }
      res.status(404).json({
        error: `Roblox user "${rawUsername}" was not found.`,
      });
      return;
    }

    const userId = Number(matched.id);

    const [profileOutcome, avatarOutcome] = await Promise.allSettled([
      fetchJsonWithTimeout(`https://users.roblox.com/v1/users/${userId}`),
      getRobloxAvatarUrl(userId),
    ]);

    const profileRes = profileOutcome.status === 'fulfilled' ? profileOutcome.value : null;
    const avatarUrl = avatarOutcome.status === 'fulfilled' ? avatarOutcome.value : null;

    const userPayload = {
      id: userId,
      name: matched.name,
      displayName: matched.displayName || matched.name,
      hasVerifiedBadge: Boolean(matched.hasVerifiedBadge),
      created: profileRes?.data?.created || null,
      isBanned: Boolean(profileRes?.data?.isBanned),
      avatarUrl,
    };

    if (lookupCache.size > 500) {
      const oldestKey = lookupCache.keys().next().value;
      if (oldestKey) lookupCache.delete(oldestKey);
    }
    lookupCache.set(cacheKey, { user: userPayload, cachedAt: Date.now() });

    const code = generateChallengeCode();
    verificationChallenges.set(userId, {
      userId,
      username: matched.name,
      displayName: matched.displayName || matched.name,
      avatarUrl: avatarUrl || '',
      code,
      createdAt: Date.now(),
    });
    const challengeToken = createRobloxChallengeToken({
      userId,
      username: matched.name,
      displayName: matched.displayName || matched.name,
      avatarUrl: avatarUrl || '',
      code,
    });

    res.json({
      user: userPayload,
      challengeCode: code,
      challengeToken,
    });
  } catch {
    // Avoid 502/503/504 because reverse proxies intercept them with HTML pages
    res.status(500).json({
      error: 'Unable to reach Roblox Users API right now. Please try again.',
    });
  }
});

// 5. Verify Roblox Bio using 2026-compatible Roblox APIs
app.post('/api/roblox/verify-bio', async (req, res) => {
  try {
    const userId = Number(req.body?.userId);
    const clientCode = typeof req.body?.challengeCode === 'string' ? req.body.challengeCode.trim() : '';
    const challengeToken = typeof req.body?.challengeToken === 'string' ? req.body.challengeToken.trim() : '';

    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ verified: false, error: 'Invalid Roblox user ID.' });
      return;
    }

    const tokenData = verifyRobloxChallengeToken(challengeToken, userId);
    const stored = verificationChallenges.get(userId);
    const expectedCode = tokenData?.code || clientCode || stored?.code || '';
    if (!expectedCode) {
      res.status(400).json({
        verified: false,
        error: 'Verification session expired. Please look up your username again.',
      });
      return;
    }

    const diagnostics: Array<{ endpoint: string; status: number; bioReturned: boolean; note: string }> = [];
    let resolvedBio: string | null = null;
    let resolvedMethod: string | null = null;

    const openCloudKey = process.env.ROBLOX_OPEN_CLOUD_API_KEY?.trim();
    if (openCloudKey) {
      const ocRes = await fetchJsonWithTimeout(`https://apis.roblox.com/cloud/v2/users/${userId}`, {
        headers: { 'x-api-key': openCloudKey },
      });
      const aboutText = typeof ocRes.data?.about === 'string' ? ocRes.data.about : null;
      diagnostics.push({
        endpoint: 'Open Cloud v2 (/cloud/v2/users/{id})',
        status: ocRes.status,
        bioReturned: aboutText !== null && aboutText.length > 0,
        note: ocRes.ok
          ? aboutText
            ? 'Bio fetched via Open Cloud v2.'
            : 'Open Cloud v2 responded, but user bio is empty or restricted by user privacy settings.'
          : 'Open Cloud v2 key rejected or insufficient scope.',
      });
      if (aboutText !== null) {
        resolvedBio = aboutText;
        resolvedMethod = 'open-cloud-v2';
      }
    } else {
      diagnostics.push({
        endpoint: 'Open Cloud v2 (/cloud/v2/users/{id})',
        status: 401,
        bioReturned: false,
        note: 'ROBLOX_OPEN_CLOUD_API_KEY not set in server secrets.',
      });
    }

    if (resolvedBio === null) {
      const robloxCookie = process.env.ROBLOX_COOKIE?.trim();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (robloxCookie) {
        headers['Cookie'] = robloxCookie.startsWith('.ROBLOSECURITY=')
          ? robloxCookie
          : `.ROBLOSECURITY=${robloxCookie}`;
      }

      const ppRes = await fetchJsonWithTimeout(
        'https://apis.roblox.com/profile-platform-api/v1/profiles/get',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            includeComponentOrdering: true,
            profileId: String(userId),
            profileType: 'User',
            components: [{ component: 'About' }],
          }),
        }
      );

      const aboutComp = ppRes.data?.components?.About;
      const ppBio =
        typeof aboutComp?.about === 'string'
          ? aboutComp.about
          : typeof aboutComp?.description === 'string'
            ? aboutComp.description
            : null;

      diagnostics.push({
        endpoint: 'Profile Platform API (/profile-platform-api/v1/profiles/get)',
        status: ppRes.status,
        bioReturned: ppBio !== null && ppBio.length > 0,
        note:
          ppBio !== null
            ? 'Bio fetched via Profile Platform About component.'
            : robloxCookie
              ? 'Profile Platform returned no About component (user bio may be restricted).'
              : 'Requires authenticated .ROBLOSECURITY session since Roblox 2026 privacy update.',
      });

      if (ppBio !== null) {
        resolvedBio = ppBio;
        resolvedMethod = 'profile-platform';
      }
    }

    if (resolvedBio === null) {
      const v1Res = await fetchJsonWithTimeout(`https://users.roblox.com/v1/users/${userId}`);
      const legacyDesc = typeof v1Res.data?.description === 'string' ? v1Res.data.description : null;
      diagnostics.push({
        endpoint: 'Legacy Users v1 (/v1/users/{id})',
        status: v1Res.status,
        bioReturned: legacyDesc !== null && legacyDesc.length > 0,
        note:
          legacyDesc === null
            ? 'Roblox removed public "description" from unauthenticated users.v1 responses (Aug–Dec 2026 privacy update).'
            : 'Legacy description field returned.',
      });

      if (legacyDesc !== null) {
        resolvedBio = legacyDesc;
        resolvedMethod = 'users-v1';
      }
    }

    if (resolvedBio === null) {
      res.json({
        verified: false,
        reason: 'BIO_HIDDEN_BY_ROBLOX_2026_API',
        message:
          'Roblox hid public bio descriptions from unauthenticated API calls in their late-2026 privacy update. Add ROBLOX_OPEN_CLOUD_API_KEY (or ROBLOX_COOKIE) in Secrets for live bio reading, or verify via account lookup below.',
        diagnostics,
      });
      return;
    }

    const normalizedBio = resolvedBio.toLowerCase();
    const normalizedCode = expectedCode.toLowerCase();
    const matched = normalizedBio.includes(normalizedCode);

    if (matched) {
      verificationChallenges.delete(userId);
      const wantSignIn = Boolean(req.body?.signIn);

      if (wantSignIn) {
        const robloxUsername = tokenData?.username || stored?.username || `Player_${userId}`;
        const displayName = tokenData?.displayName || stored?.displayName || robloxUsername;
        const avatarUrl =
          tokenData?.avatarUrl || stored?.avatarUrl || (await getRobloxAvatarUrl(userId)) || '';
        const methodLabel = `Roblox Bio Verified (${resolvedMethod})`;

        const isRobloxOwner = robloxUsername.toLowerCase() === OWNER_ROBLOX_USERNAME;
        const profile = upsertRobloxProfile(userId, {
          robloxId: userId,
          robloxUsername,
          displayName,
          avatarUrl,
          rank: isRobloxOwner ? 'Owner' : undefined,
          role: isRobloxOwner ? 'Owner' : undefined,
          permissions: isRobloxOwner ? defaultPermissionsForRoleServer('Owner') : undefined,
          isVerified: true,
          verificationMethod: methodLabel,
        });
        upsertRegisteredUserSnapshot({
          uid: profile.mergedIntoFirebaseUid || profile.firebaseUid || `roblox_${userId}`,
          authProvider: 'roblox',
          robloxId: userId,
          robloxUsername: profile.robloxUsername,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl,
          rank: profile.rank,
          role: profile.role,
          permissions: profile.permissions,
          gems: profile.gems,
          inventory: profile.inventory,
          totalWagered: profile.totalWagered,
          netProfit: profile.netProfit,
          biggestWin: profile.biggestWin,
          played: profile.played,
          won: profile.won,
          lost: profile.lost,
          isVerified: true,
          verificationMethod: methodLabel,
        });

        const sessionPayload = {
          robloxId: userId,
          robloxUsername,
          displayName,
          avatarUrl,
          verificationMethod: methodLabel,
        };
        const sessionId = createRobloxSessionToken(sessionPayload);
        res.cookie(ROBLOX_SESSION_COOKIE_NAME, sessionId, {
          ...getBaseCookieOptions(req),
          maxAge: 14 * 24 * 60 * 60 * 1000,
        });

        res.json({
          verified: true,
          method: resolvedMethod,
          bioSnippet: resolvedBio.slice(0, 180),
          diagnostics,
          connected: true,
          sessionToken: sessionId,
          robloxUser: {
            id: userId,
            username: robloxUsername,
            displayName,
            avatarUrl,
            verificationMethod: methodLabel,
          },
          profile,
          trades: listTradesForRoblox(userId),
          transactions: listRobloxTransactions(userId),
        });
        return;
      }

      res.json({
        verified: true,
        method: resolvedMethod,
        bioSnippet: resolvedBio.slice(0, 180),
        diagnostics,
      });
      return;
    }

    res.json({
      verified: false,
      reason: 'CODE_NOT_FOUND',
      message: `Code "${expectedCode}" was not found in your Roblox bio yet. Save your Roblox bio and click Verify again (or check that your Bio visibility is set to Everyone).`,
      currentBio: resolvedBio.slice(0, 180),
      diagnostics,
    });
  } catch {
    // Avoid 502/503/504 because reverse proxies intercept them with HTML pages
    res.status(500).json({
      verified: false,
      error: 'Failed to verify Roblox bio due to an upstream API error.',
    });
  }
});

// 5b. Roblox Bio Sign-In Session Status + Saved Progress
app.get('/api/roblox/auth/status', (req, res) => {
  const sid = getRobloxSessionId(req);
  const session = getRobloxSession(sid);
  if (!session) {
    res.json({ connected: false });
    return;
  }

  const profile = getRobloxProfile(session.robloxId);
  res.json({
    connected: true,
    robloxUser: {
      id: session.robloxId,
      username: profile?.robloxUsername || session.robloxUsername,
      displayName: profile?.displayName || session.displayName,
      avatarUrl: profile?.avatarUrl || session.avatarUrl,
      verificationMethod: profile?.verificationMethod || session.verificationMethod,
    },
    profile,
    trades: listTradesForRoblox(session.robloxId),
    transactions: listRobloxTransactions(session.robloxId),
  });
});

// 5c. Roblox Session Logout
app.post('/api/roblox/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = getRobloxSessionId(req);
  deleteRobloxSession(sid);
  res.clearCookie(ROBLOX_SESSION_COOKIE_NAME, getBaseCookieOptions(req));
  res.json({ ok: true });
});

// 5d. Sync Firebase / Discord Profile Progress to Roblox ID Backup Store
app.post('/api/roblox/sync-profile', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const robloxSid = getRobloxSessionId(req);
  const robloxSession = getRobloxSession(robloxSid);
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);
  const discordSid = getDiscordSessionId(req);
  const discordSession = getDiscordSession(discordSid);

  if (!robloxSession && !fbToken && !discordSession) {
    res.status(401).json({ error: 'Authentication required to sync Roblox progress.' });
    return;
  }

  const body = req.body || {};
  const robloxId = Math.round(Number(body.robloxId || robloxSession?.robloxId || 0));
  if (!Number.isInteger(robloxId) || robloxId <= 0) {
    res.status(400).json({ error: 'Valid robloxId is required.' });
    return;
  }

  const existing = getRobloxProfile(robloxId);
  const hasExistingProgress =
    Boolean(existing) &&
    ((existing?.gems || 0) > 0 ||
      (existing?.inventory?.length || 0) > 0 ||
      (existing?.totalWagered || 0) > 0);

  const incomingGems = Math.max(0, Math.round(Number(body.gems) || 0));
  const incomingInv = Array.isArray(body.inventory)
    ? body.inventory.slice(0, 100).map(sanitizeStoredPet)
    : [];

  const isRobloxOwner =
    Boolean(robloxSession && robloxSession.robloxUsername.toLowerCase() === OWNER_ROBLOX_USERNAME) ||
    isOwnerEmailServer(fbToken?.email, fbToken?.emailVerified);
  const resolvedRole: StoredUserRole = isRobloxOwner
    ? 'Owner'
    : normalizeRoleServer(existing?.role || existing?.rank || 'Player');

  const nextProfile = upsertRobloxProfile(robloxId, {
    discordId:
      typeof body.discordId === 'string' && body.discordId
        ? body.discordId.slice(0, 32)
        : discordSession?.discordUser.id || existing?.discordId,
    discordUsername:
      typeof body.discordUsername === 'string' && body.discordUsername
        ? body.discordUsername.slice(0, 64)
        : discordSession?.discordUser.username || existing?.discordUsername,
    discordAvatarUrl:
      typeof body.discordAvatarUrl === 'string' && body.discordAvatarUrl
        ? body.discordAvatarUrl.slice(0, 512)
        : discordSession?.discordUser.avatarUrl || existing?.discordAvatarUrl,
    firebaseUid: fbToken?.uid || existing?.firebaseUid,
    mergedIntoFirebaseUid:
      typeof body.mergedIntoFirebaseUid === 'string' && body.mergedIntoFirebaseUid
        ? body.mergedIntoFirebaseUid.slice(0, 128)
        : existing?.mergedIntoFirebaseUid,
    robloxId,
    robloxUsername:
      typeof body.robloxUsername === 'string' && body.robloxUsername.trim()
        ? body.robloxUsername.trim().slice(0, 32)
        : existing?.robloxUsername || robloxSession?.robloxUsername || 'Player',
    displayName:
      typeof body.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim().slice(0, 48)
        : existing?.displayName || robloxSession?.displayName || 'Player',
    avatarUrl:
      typeof body.avatarUrl === 'string' && body.avatarUrl.trim()
        ? body.avatarUrl.trim().slice(0, 512)
        : existing?.avatarUrl || robloxSession?.avatarUrl || '',
    rank: resolvedRole,
    role: resolvedRole,
    permissions: isRobloxOwner
      ? defaultPermissionsForRoleServer('Owner')
      : existing?.permissions,
    gems:
      incomingGems > 0 || !hasExistingProgress || Boolean(body.forceOverwrite)
        ? incomingGems
        : existing!.gems,
    inventory:
      incomingInv.length > 0 || !hasExistingProgress || Boolean(body.forceOverwrite)
        ? incomingInv
        : existing!.inventory,
    totalWagered: Math.max(Math.round(Number(body.totalWagered) || 0), existing?.totalWagered || 0),
    netProfit:
      typeof body.netProfit === 'number' && (body.played > 0 || !hasExistingProgress)
        ? Math.round(body.netProfit)
        : existing?.netProfit || 0,
    biggestWin: Math.max(Math.round(Number(body.biggestWin) || 0), existing?.biggestWin || 0),
    played: Math.max(Math.round(Number(body.played) || 0), existing?.played || 0),
    won: Math.max(Math.round(Number(body.won) || 0), existing?.won || 0),
    lost: Math.max(Math.round(Number(body.lost) || 0), existing?.lost || 0),
    isVerified: Boolean(body.isVerified) || Boolean(existing?.isVerified),
    verificationMethod:
      typeof body.verificationMethod === 'string' && body.verificationMethod
        ? body.verificationMethod.slice(0, 64)
        : existing?.verificationMethod || 'Roblox Bio Verified',
  });

  res.json({
    ok: true,
    profile: nextProfile,
    trades: listTradesForRoblox(robloxId),
  });
});

// 6. Batch fetch real Roblox avatar headshots
app.get('/api/roblox/avatars', async (req, res) => {
  try {
    const rawIds = typeof req.query.userIds === 'string' ? req.query.userIds : '';
    const ids = rawIds
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 30);

    if (ids.length === 0) {
      res.json({ avatars: {} });
      return;
    }

    const result: Record<number, string> = {};
    const missing: number[] = [];

    for (const id of ids) {
      const cached = avatarCache.get(id);
      if (cached && Date.now() - cached.cachedAt < 1000 * 60 * 30) {
        result[id] = cached.url;
      } else {
        missing.push(id);
      }
    }

    if (missing.length > 0) {
      const thumbRes = await fetchJsonWithTimeout(
        `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${missing.join(',')}&size=150x150&format=Png&isCircular=false`
      );
      if (Array.isArray(thumbRes.data?.data)) {
        for (const item of thumbRes.data.data) {
          if (item?.targetId && typeof item?.imageUrl === 'string') {
            avatarCache.set(Number(item.targetId), { url: item.imageUrl, cachedAt: Date.now() });
            result[Number(item.targetId)] = item.imageUrl;
          }
        }
      }
    }

    res.json({ avatars: result });
  } catch {
    res.json({ avatars: {} });
  }
});

function buildDiscordAuthorizeUrl(req: express.Request, proofHash: string | null) {
  const clientId = readCleanEnv('DISCORD_CLIENT_ID');
  const clientSecret = readCleanEnv('DISCORD_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    return {
      error: !clientId
        ? 'DISCORD_CLIENT_ID is not configured on the server.'
        : 'DISCORD_CLIENT_SECRET is not configured on the server.',
    } as const;
  }

  const botToken = readCleanEnv('DISCORD_BOT_TOKEN').replace(/^Bot\s+/i, '').trim();
  const guildId = readCleanEnv('DISCORD_GUILD_ID');
  const hasGuildAutoJoin = Boolean(botToken && /^\d{15,22}$/.test(guildId));

  const redirectUri = getRedirectUri('/auth/callback', req);
  const { state, nonce } = createOAuthState(proofHash, redirectUri);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: hasGuildAutoJoin ? 'identify email guilds guilds.join' : 'identify email guilds',
    state,
    prompt: 'consent',
  });

  return {
    url: `https://discord.com/oauth2/authorize?${params.toString()}`,
    redirectUri,
    nonce,
  } as const;
}

// 7. Discord OAuth2 Authorization URL (returns Discord authorize URL for popup)
app.get(['/api/auth/url', '/api/auth/discord/url'], (req, res) => {
  const proofHash = typeof req.query['proofHash'] === 'string' ? req.query['proofHash'].trim() : null;
  const built = buildDiscordAuthorizeUrl(req, proofHash);
  if ('error' in built) {
    res.status(500).json({ error: built.error });
    return;
  }
  res.cookie(STATE_COOKIE_NAME, built.nonce, {
    ...getStateCookieOptions(req),
    maxAge: 10 * 60 * 1000,
  });
  res.json({ url: built.url, redirectUri: built.redirectUri });
});

// 7b. Direct Redirect Start Route (for <a target="_blank"> fallback when popups/iframes intercept window.open)
app.get(['/api/auth/start', '/auth/discord/start'], (req, res) => {
  const proofHash = typeof req.query['proofHash'] === 'string' ? req.query['proofHash'].trim() : null;
  const built = buildDiscordAuthorizeUrl(req, proofHash);
  if ('error' in built) {
    res
      .status(500)
      .type('html')
      .send(renderOAuthCallbackHtml(false, built.error));
    return;
  }
  res.cookie(STATE_COOKIE_NAME, built.nonce, {
    ...getStateCookieOptions(req),
    maxAge: 10 * 60 * 1000,
  });
  res.redirect(302, built.url);
});

// 8. Discord OAuth2 Callback (register BOTH /auth/callback and /auth/callback/)
app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const errorDesc =
    typeof req.query['error_description'] === 'string' ? req.query['error_description'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;
  const fallbackRedirectUri = getRedirectUri('/auth/callback', req);

  res.clearCookie(STATE_COOKIE_NAME, getStateCookieOptions(req));

  if (error || !code) {
    res
      .status(400)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          errorDesc || error || 'Missing Discord authorization code.',
          undefined,
          fallbackRedirectUri
        )
      );
    return;
  }

  const stateResult = consumeOAuthState(state, stateNonce);
  if (stateResult.status === 'invalid') {
    res
      .status(400)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          'Invalid or expired OAuth state. Please close this window and try signing in again.',
          undefined,
          fallbackRedirectUri
        )
      );
    return;
  }

  const redirectUri = stateResult.redirectUri || fallbackRedirectUri;
  const clientId = readCleanEnv('DISCORD_CLIENT_ID');
  const clientSecret = readCleanEnv('DISCORD_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    res
      .status(500)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          'Discord OAuth secrets (DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET) are not configured on the server.',
          undefined,
          redirectUri
        )
      );
    return;
  }

  try {
    const tokenResp = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      refresh_token?: string;
      error_description?: string;
      error?: string;
    };

    if (!tokenResp.ok || !tokenData.access_token) {
      const rawErr = tokenData.error_description || tokenData.error || `Discord returned HTTP ${tokenResp.status}.`;
      if (tokenResp.status === 401 || tokenData.error === 'invalid_client' || tokenData.error === 'unauthorized_client') {
        throw new Error(
          'Discord returned Unauthorized (invalid_client). Double-check DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in AI Studio Secrets (no quotes or extra spaces).'
        );
      }
      if (tokenData.error === 'invalid_grant' || rawErr.toLowerCase().includes('redirect_uri')) {
        throw new Error(
          `Discord rejected redirect URI or expired code (${rawErr}). Add ${redirectUri} under Discord Developer Portal → OAuth2 → Redirects.`
        );
      }
      throw new Error(rawErr);
    }

    const userResp = await fetch('https://discord.com/api/users/@me', {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
    });
    const rawUser = (await userResp.json()) as {
      id?: string;
      username?: string;
      global_name?: string;
      avatar?: string;
      email?: string;
    };
    if (!userResp.ok || !rawUser.id || !rawUser.username) {
      throw new Error('Failed to fetch Discord user profile.');
    }

    const avatarUrl = rawUser.avatar
      ? `https://cdn.discordapp.com/avatars/${rawUser.id}/${rawUser.avatar}.png?size=256`
      : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(rawUser.id) >> 22n) % 6}.png`;

    // Automatically add user to your Discord Server (requires DISCORD_BOT_TOKEN + DISCORD_GUILD_ID)
    const joinResult = await addDiscordUserToGuild(rawUser.id, tokenData.access_token);

    const discordIdentity = {
      id: rawUser.id,
      username: rawUser.username,
      globalName: rawUser.global_name || rawUser.username,
      avatarUrl,
      email: rawUser.email || null,
    };

    const updatedDiscordProfile = upsertDiscordProfile(rawUser.id, {
      discordUsername: discordIdentity.username,
      discordDisplayName: discordIdentity.globalName,
      discordAvatarUrl: discordIdentity.avatarUrl,
      guildJoined: joinResult.status === 'joined' || joinResult.status === 'already_member',
      isVerified: true,
    });

    upsertRegisteredUserSnapshot({
      uid: updatedDiscordProfile.firebaseUid || `discord_${rawUser.id}`,
      authProvider: updatedDiscordProfile.firebaseUid ? 'google' : 'discord',
      robloxId: updatedDiscordProfile.robloxId,
      robloxUsername: updatedDiscordProfile.robloxUsername || discordIdentity.username,
      displayName: updatedDiscordProfile.displayName || discordIdentity.globalName,
      avatarUrl: updatedDiscordProfile.avatarUrl || discordIdentity.avatarUrl,
      rank: updatedDiscordProfile.rank,
      role: updatedDiscordProfile.role,
      permissions: updatedDiscordProfile.permissions,
      gems: updatedDiscordProfile.gems,
      inventory: updatedDiscordProfile.inventory,
      totalWagered: updatedDiscordProfile.totalWagered,
      netProfit: updatedDiscordProfile.netProfit,
      biggestWin: updatedDiscordProfile.biggestWin,
      played: updatedDiscordProfile.played,
      won: updatedDiscordProfile.won,
      lost: updatedDiscordProfile.lost,
      isVerified: updatedDiscordProfile.isVerified,
      verificationMethod: updatedDiscordProfile.verificationMethod,
      discordId: rawUser.id,
      discordUsername: discordIdentity.username,
      discordAvatarUrl: discordIdentity.avatarUrl,
      discordGuildJoined: updatedDiscordProfile.guildJoined,
      isMuted: updatedDiscordProfile.isMuted,
      mutedUntilMs: updatedDiscordProfile.mutedUntilMs,
      muteReason: updatedDiscordProfile.muteReason,
      isBanned: updatedDiscordProfile.isBanned,
      banReason: updatedDiscordProfile.banReason,
      warnings: updatedDiscordProfile.warnings,
    });

    const sessionPayload = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      discordUser: discordIdentity,
      guildJoinStatus: joinResult.status,
      guildJoinError: joinResult.error,
    };
    const sessionId = createDiscordSessionToken(sessionPayload);

    const claimCode = createPendingClaim(stateResult.proofHash, sessionId, sessionPayload);

    if (stateResult.status === 'valid') {
      saveDiscordSession(sessionId, sessionPayload);
      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...getBaseCookieOptions(req),
        maxAge: 14 * 24 * 60 * 60 * 1000,
      });
    }

    res.type('html').send(renderOAuthCallbackHtml(true, undefined, claimCode));
  } catch (err) {
    console.error('Discord OAuth callback error:', err);
    // Avoid 502/503/504 because AI Studio proxy intercepts them
    res
      .status(500)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          err instanceof Error ? err.message : 'Discord token exchange failed.',
          undefined,
          redirectUri
        )
      );
  }
});

// 8b. Claim Discord session using browser-bound proof (works even if 3P iframe cookies are blocked)
app.post('/api/auth/claim', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const claimCode = typeof req.body?.claimCode === 'string' ? req.body.claimCode.trim() : '';
  const clientProof = typeof req.body?.clientProof === 'string' ? req.body.clientProof.trim() : '';
  const claimed = consumePendingClaim(claimCode, clientProof);

  if (!claimed) {
    res.status(403).json({ error: 'Invalid or expired Discord verification claim.' });
    return;
  }

  res.cookie(SESSION_COOKIE_NAME, claimed.sessionId, {
    ...getBaseCookieOptions(req),
    maxAge: 14 * 24 * 60 * 60 * 1000,
  });

  const profile = getDiscordProfile(claimed.session.discordUser.id);
  const trades = listTradesForDiscord(claimed.session.discordUser.id);
  const transactions = listDiscordTransactions(claimed.session.discordUser.id);

  res.json({
    connected: true,
    sessionToken: claimed.sessionId,
    discordUser: claimed.session.discordUser,
    guildJoinStatus: claimed.session.guildJoinStatus,
    guildJoinError: claimed.session.guildJoinError || null,
    profile,
    trades,
    transactions,
  });
});

// 8c. Pollable Claim by Browser Proof (for COOP / partitioned iframe fallback when opener/BroadcastChannel fails)
app.post('/api/auth/claim-by-proof', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const clientProof = typeof req.body?.clientProof === 'string' ? req.body.clientProof.trim() : '';
  const claimed = consumePendingClaimByProof(clientProof);
  if (!claimed) {
    res.json({ connected: false });
    return;
  }

  res.cookie(SESSION_COOKIE_NAME, claimed.sessionId, {
    ...getBaseCookieOptions(req),
    maxAge: 14 * 24 * 60 * 60 * 1000,
  });

  const profile = getDiscordProfile(claimed.session.discordUser.id);
  const trades = listTradesForDiscord(claimed.session.discordUser.id);
  const transactions = listDiscordTransactions(claimed.session.discordUser.id);

  res.json({
    connected: true,
    sessionToken: claimed.sessionId,
    discordUser: claimed.session.discordUser,
    guildJoinStatus: claimed.session.guildJoinStatus,
    guildJoinError: claimed.session.guildJoinError || null,
    profile,
    trades,
    transactions,
  });
});

// 9. Discord Session Status + Saved Progress
app.get('/api/auth/status', (req, res) => {
  const sid = getDiscordSessionId(req);
  const session = getDiscordSession(sid);
  if (!session) {
    res.json({ connected: false });
    return;
  }

  const profile = getDiscordProfile(session.discordUser.id);
  const trades = listTradesForDiscord(session.discordUser.id);
  const transactions = listDiscordTransactions(session.discordUser.id);

  res.json({
    connected: true,
    discordUser: session.discordUser,
    guildJoinStatus: session.guildJoinStatus,
    guildJoinError: session.guildJoinError || null,
    profile,
    trades,
    transactions,
  });
});

// 10. Discord Session Logout (strict Origin CSRF validation)
app.post('/api/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = getDiscordSessionId(req);
  deleteDiscordSession(sid);
  res.clearCookie(SESSION_COOKIE_NAME, getBaseCookieOptions(req));
  res.json({ ok: true });
});

// 11. Public Discord Bot & OAuth Config Status (booleans + public redirectUri only)
app.get('/api/discord/config-status', (req, res) => {
  const status = getDiscordBotStatus();
  res.json({
    oauthConfigured: status.oauthConfigured,
    botConfigured: status.botConfigured,
    guildConfigured: status.guildConfigured,
    botOnline: status.botOnline,
    ownerOnlyTickets: status.ownerOnlyTickets,
    redirectUri: getRedirectUri('/auth/callback', req),
  });
});

// 11b. Retry Auto-Join Discord Server for active Discord session
app.post('/api/discord/retry-join', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = getDiscordSessionId(req);
  const session = getDiscordSession(sid);
  if (!session) {
    res.status(401).json({ error: 'Discord session not active.' });
    return;
  }
  const joinResult = await addDiscordUserToGuild(session.discordUser.id, session.accessToken);
  session.guildJoinStatus = joinResult.status;
  session.guildJoinError = joinResult.error;
  const refreshedToken = createDiscordSessionToken({
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    discordUser: session.discordUser,
    guildJoinStatus: joinResult.status,
    guildJoinError: joinResult.error,
  });
  res.cookie(SESSION_COOKIE_NAME, refreshedToken, {
    ...getBaseCookieOptions(req),
    maxAge: 14 * 24 * 60 * 60 * 1000,
  });
  upsertDiscordProfile(session.discordUser.id, {
    guildJoined: joinResult.status === 'joined' || joinResult.status === 'already_member',
  });
  const profile = getDiscordProfile(session.discordUser.id);
  res.json({
    connected: true,
    sessionToken: refreshedToken,
    discordUser: session.discordUser,
    guildJoinStatus: joinResult.status,
    guildJoinError: joinResult.error || null,
    profile,
    trades: listTradesForDiscord(session.discordUser.id),
    transactions: listDiscordTransactions(session.discordUser.id),
  });
});

async function resolveStaffCaller(
  req: express.Request,
  requiredCap?: keyof StoredUserPermissions
): Promise<{
  uid: string;
  username: string;
  isOwner: boolean;
  role: StoredUserRole;
  permissions: StoredUserPermissions;
  allowed: boolean;
} | null> {
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);
  const discordSid = getDiscordSessionId(req);
  const discordSession = getDiscordSession(discordSid);
  const robloxSid = getRobloxSessionId(req);
  const robloxSession = getRobloxSession(robloxSid);

  if (!fbToken && !discordSession && !robloxSession) {
    return null;
  }

  const isEmailOwner = isOwnerEmailServer(fbToken?.email, fbToken?.emailVerified);
  const isRobloxOwner =
    Boolean(robloxSession) &&
    robloxSession!.robloxUsername.trim().toLowerCase() === OWNER_ROBLOX_USERNAME;

  const primaryUid =
    fbToken?.uid ||
    (discordSession
      ? `discord_${discordSession.discordUser.id}`
      : `roblox_${robloxSession!.robloxId}`);

  const stored =
    findStoredUserByUid(primaryUid) ||
    (discordSession ? findStoredUserByUid(`discord_${discordSession.discordUser.id}`) : null) ||
    (robloxSession ? findStoredUserByUid(`roblox_${robloxSession.robloxId}`) : null);

  const isLinkedDiscordOwner = Boolean(
    discordSession &&
      stored?.robloxUsername?.trim().toLowerCase() === OWNER_ROBLOX_USERNAME &&
      stored?.isVerified
  );

  const isOwner = isEmailOwner || isRobloxOwner || isLinkedDiscordOwner;
  const role: StoredUserRole = isOwner
    ? 'Owner'
    : normalizeRoleServer(stored?.role || stored?.rank || 'Player');
  const permissions: StoredUserPermissions = isOwner
    ? defaultPermissionsForRoleServer('Owner')
    : stored?.permissions || defaultPermissionsForRoleServer(role);

  const username =
    stored?.robloxUsername ||
    robloxSession?.robloxUsername ||
    discordSession?.discordUser.username ||
    (fbToken?.email ? fbToken.email.split('@')[0] : 'Owner');

  const allowed = requiredCap
    ? isOwner || userHasCapabilityServer(role, permissions, requiredCap)
    : isOwner || userHasCapabilityServer(role, permissions, 'canAccessOwnerPanel');

  return {
    uid: primaryUid,
    username,
    isOwner,
    role,
    permissions,
    allowed,
  };
}

// 12. Owner & Staff Discord Bot Status & Invite Link
app.get('/api/discord/bot-status', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canAccessOwnerPanel');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Staff or Owner authentication required.' });
    return;
  }
  await initDiscordBot();
  res.json(getDiscordBotStatus());
});

// 13. Owner & Trade-Staff Bot Settings Update (ticket visibility toggle)
app.post('/api/discord/bot-settings', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canManageTrades');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Trade manager or Owner authentication required.' });
    return;
  }
  const ownerOnlyTickets = Boolean(req.body?.ownerOnlyTickets);
  const updated = updateBotSettings({ ownerOnlyTickets });
  res.json({ ok: true, settings: updated });
});

// 14. Sync Firebase Profile <-> Discord Progress Snapshot
app.post('/api/discord/sync-profile', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = getDiscordSessionId(req);
  const session = getDiscordSession(sid);
  if (!session) {
    res.status(401).json({ error: 'Discord session not active.' });
    return;
  }

  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);
  const body = req.body || {};

  const existing = getDiscordProfile(session.discordUser.id);
  const hasExistingProgress =
    Boolean(existing) &&
    ((existing?.gems || 0) > 0 ||
      (existing?.inventory?.length || 0) > 0 ||
      (existing?.totalWagered || 0) > 0 ||
      (existing?.robloxId || 0) > 0);

  const incomingGems = Math.max(0, Math.round(Number(body.gems) || 0));
  const incomingInv = Array.isArray(body.inventory)
    ? body.inventory.slice(0, 100).map(sanitizeStoredPet)
    : [];

  const nextRobloxUsername =
    typeof body.robloxUsername === 'string' && body.robloxUsername.trim()
      ? body.robloxUsername.trim().slice(0, 32)
      : existing?.robloxUsername || session.discordUser.username;
  const nextIsVerified = Boolean(body.isVerified) || Boolean(existing?.isVerified);
  const isOwnerCaller =
    isOwnerEmailServer(fbToken?.email, fbToken?.emailVerified) ||
    (nextIsVerified && nextRobloxUsername.toLowerCase() === OWNER_ROBLOX_USERNAME);
  const resolvedRole: StoredUserRole = isOwnerCaller
    ? 'Owner'
    : normalizeRoleServer(existing?.role || existing?.rank);

  // Only overwrite stored balances if incoming has real profile data or no existing progress
  const nextProfile = upsertDiscordProfile(session.discordUser.id, {
    discordUsername: session.discordUser.username,
    discordDisplayName: session.discordUser.globalName,
    discordAvatarUrl: session.discordUser.avatarUrl,
    firebaseUid: fbToken?.uid || existing?.firebaseUid,
    mergedIntoFirebaseUid:
      typeof body.mergedIntoFirebaseUid === 'string' && body.mergedIntoFirebaseUid
        ? body.mergedIntoFirebaseUid.slice(0, 128)
        : existing?.mergedIntoFirebaseUid,
    robloxId: Number(body.robloxId) > 0 ? Math.round(Number(body.robloxId)) : existing?.robloxId || 0,
    robloxUsername: nextRobloxUsername,
    displayName:
      typeof body.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim().slice(0, 48)
        : existing?.displayName || session.discordUser.globalName,
    avatarUrl:
      typeof body.avatarUrl === 'string' && body.avatarUrl.trim()
        ? body.avatarUrl.trim().slice(0, 512)
        : existing?.avatarUrl || session.discordUser.avatarUrl,
    rank: resolvedRole,
    role: resolvedRole,
    permissions: isOwnerCaller ? defaultPermissionsForRoleServer('Owner') : existing?.permissions,
    gems:
      incomingGems > 0 || !hasExistingProgress || Boolean(body.forceOverwrite)
        ? incomingGems
        : existing!.gems,
    inventory:
      incomingInv.length > 0 || !hasExistingProgress || Boolean(body.forceOverwrite)
        ? incomingInv
        : existing!.inventory,
    totalWagered: Math.max(
      Math.round(Number(body.totalWagered) || 0),
      existing?.totalWagered || 0
    ),
    netProfit:
      typeof body.netProfit === 'number' && (body.played > 0 || !hasExistingProgress)
        ? Math.round(body.netProfit)
        : existing?.netProfit || 0,
    biggestWin: Math.max(
      Math.round(Number(body.biggestWin) || 0),
      existing?.biggestWin || 0
    ),
    played: Math.max(Math.round(Number(body.played) || 0), existing?.played || 0),
    won: Math.max(Math.round(Number(body.won) || 0), existing?.won || 0),
    lost: Math.max(Math.round(Number(body.lost) || 0), existing?.lost || 0),
    isVerified: nextIsVerified,
    verificationMethod:
      typeof body.verificationMethod === 'string' && body.verificationMethod
        ? body.verificationMethod.slice(0, 64)
        : existing?.verificationMethod || 'Discord Verified',
  });

  upsertRegisteredUserSnapshot({
    uid: nextProfile.firebaseUid || `discord_${session.discordUser.id}`,
    authProvider: nextProfile.firebaseUid ? 'google' : 'discord',
    robloxId: nextProfile.robloxId,
    robloxUsername: nextProfile.robloxUsername,
    displayName: nextProfile.displayName,
    avatarUrl: nextProfile.avatarUrl,
    rank: nextProfile.rank,
    role: nextProfile.role,
    permissions: nextProfile.permissions,
    gems: nextProfile.gems,
    inventory: nextProfile.inventory,
    totalWagered: nextProfile.totalWagered,
    netProfit: nextProfile.netProfit,
    biggestWin: nextProfile.biggestWin,
    played: nextProfile.played,
    won: nextProfile.won,
    lost: nextProfile.lost,
    isVerified: nextProfile.isVerified,
    verificationMethod: nextProfile.verificationMethod,
    discordId: session.discordUser.id,
    discordUsername: session.discordUser.username,
    discordAvatarUrl: session.discordUser.avatarUrl,
    discordGuildJoined: nextProfile.guildJoined,
  });

  res.json({
    ok: true,
    profile: nextProfile,
    trades: listTradesForDiscord(session.discordUser.id),
  });
});

// 15. Link Roblox Account for Discord-Authenticated Users
app.post('/api/discord/link-roblox', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = getDiscordSessionId(req);
  const session = getDiscordSession(sid);
  if (!session) {
    res.status(401).json({ error: 'Discord session required.' });
    return;
  }

  const robloxId = Math.max(0, Math.round(Number(req.body?.robloxId) || 0));
  const robloxUsername =
    typeof req.body?.robloxUsername === 'string'
      ? req.body.robloxUsername.trim().slice(0, 32)
      : '';
  const displayName =
    typeof req.body?.displayName === 'string'
      ? req.body.displayName.trim().slice(0, 48)
      : robloxUsername;
  const avatarUrl =
    typeof req.body?.avatarUrl === 'string'
      ? req.body.avatarUrl.trim().slice(0, 512)
      : '';
  const verificationMethod =
    typeof req.body?.verificationMethod === 'string'
      ? req.body.verificationMethod.trim().slice(0, 64)
      : 'Roblox Account Linked';

  if (!robloxUsername) {
    res.status(400).json({ error: 'Valid Roblox username is required.' });
    return;
  }

  const isOwnerRoblox = robloxUsername.trim().toLowerCase() === OWNER_ROBLOX_USERNAME;
  const profile = upsertDiscordProfile(session.discordUser.id, {
    robloxId,
    robloxUsername,
    displayName,
    avatarUrl,
    isVerified: true,
    verificationMethod,
    ...(isOwnerRoblox
      ? {
          rank: 'Owner',
          role: 'Owner',
          permissions: defaultPermissionsForRoleServer('Owner'),
        }
      : {}),
  });

  res.json({ ok: true, profile });
});

// 16. Create Private Discord Ticket Channel for Deposit / Withdraw
app.post('/api/discord/tickets/create', async (req, res) => {
  const sid = getDiscordSessionId(req);
  const session = getDiscordSession(sid);
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);

  if (session && !req.headers.authorization && !isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  if (!session && !fbToken) {
    res.status(401).json({ error: 'Please verify your Discord account before opening a deposit ticket.' });
    return;
  }

  const rawType = req.body?.type;
  const type: DiscordTicketTrade['type'] =
    rawType === 'withdraw_gems' || rawType === 'withdraw_items' ? rawType : 'deposit';

  const discordId =
    session?.discordUser.id ||
    (typeof req.body?.discordId === 'string' ? req.body.discordId.trim().slice(0, 32) : '');
  const discordUsername =
    session?.discordUser.username ||
    (typeof req.body?.discordUsername === 'string'
      ? req.body.discordUsername.trim().slice(0, 64)
      : '');

  if (!discordId || !/^\d{15,22}$/.test(discordId)) {
    res.status(400).json({
      error: 'Please link and verify your Discord account before submitting a deposit.',
    });
    return;
  }

  const items = Array.isArray(req.body?.items)
    ? req.body.items.slice(0, 25).map(sanitizeStoredPet)
    : [];
  const gemAmount = Math.max(0, Math.round(Number(req.body?.gemAmount) || 0));
  const note =
    typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 200) : undefined;
  const holderRobloxUsername =
    typeof req.body?.holderRobloxUsername === 'string' && req.body.holderRobloxUsername.trim()
      ? req.body.holderRobloxUsername.trim().slice(0, 32)
      : 'littlechimp_og';

  const storedProfile = getDiscordProfile(discordId);
  const robloxId = Math.max(
    0,
    Math.round(Number(req.body?.robloxId) || storedProfile?.robloxId || 0)
  );
  const robloxUsername =
    (typeof req.body?.robloxUsername === 'string' && req.body.robloxUsername.trim()
      ? req.body.robloxUsername.trim().slice(0, 32)
      : storedProfile?.robloxUsername || discordUsername || 'Player');

  const tradeId =
    typeof req.body?.tradeId === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(req.body.tradeId)
      ? req.body.tradeId
      : `tr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  const uid = fbToken?.uid || storedProfile?.firebaseUid || `discord_${discordId}`;

  const trade: DiscordTicketTrade = {
    id: tradeId,
    uid,
    firebaseUid: fbToken?.uid || storedProfile?.firebaseUid,
    discordId,
    discordUsername: discordUsername || storedProfile?.discordUsername || 'discord_user',
    robloxId,
    robloxUsername,
    type,
    note,
    items,
    gemAmount,
    status: 'pending',
    settledInFirebase: false,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
  };

  // Deduct balance in discordStore for Discord-only withdrawals
  if (storedProfile && !fbToken && (type === 'withdraw_gems' || type === 'withdraw_items')) {
    if (type === 'withdraw_gems') {
      if (storedProfile.gems < gemAmount) {
        res.status(400).json({ error: 'Insufficient Gems balance.' });
        return;
      }
      upsertDiscordProfile(discordId, { gems: storedProfile.gems - gemAmount });
    } else if (type === 'withdraw_items') {
      const ids = new Set(items.map((p: { id: string }) => p.id));
      const remaining = storedProfile.inventory.filter((p) => !ids.has(p.id));
      if (storedProfile.inventory.length - remaining.length !== items.length) {
        res.status(400).json({ error: 'Selected pets are no longer in your vault.' });
        return;
      }
      upsertDiscordProfile(discordId, { inventory: remaining });
    }
  }

  const ticketRes = await createDepositTicketChannel(trade, holderRobloxUsername);

  res.json({
    ok: true,
    trade: getTradeTicket(tradeId) || trade,
    ticketChannelId: ticketRes.channelId || null,
    ticketUrl: ticketRes.ticketUrl || null,
    ticketError: ticketRes.error || null,
  });
});

// 17. Cancel Pending Ticket (User-Owned)
app.post('/api/discord/tickets/cancel', async (req, res) => {
  const sid = getDiscordSessionId(req);
  const session = getDiscordSession(sid);
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);

  if (session && !req.headers.authorization && !isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  if (!session && !fbToken) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const tradeId = typeof req.body?.tradeId === 'string' ? req.body.tradeId.trim() : '';
  const trade = getTradeTicket(tradeId);
  if (!trade) {
    res.status(404).json({ error: 'Ticket not found.' });
    return;
  }

  const ownsByDiscord = Boolean(session && trade.discordId === session.discordUser.id);
  const ownsByFirebase = Boolean(
    fbToken && (trade.firebaseUid === fbToken.uid || trade.uid === fbToken.uid)
  );
  if (!ownsByDiscord && !ownsByFirebase) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  await syncTicketStatusToDiscord(
    tradeId,
    'declined',
    trade.robloxUsername || 'Player',
    'littlechimp_og'
  );
  res.json({ ok: true, trade: getTradeTicket(tradeId) });
});

// 18. Staff/Owner List All Discord Tickets
app.get('/api/discord/admin/tickets', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canManageTrades');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Owner or Trade Staff authentication required.' });
    return;
  }
  res.json({ tickets: listAllTicketTrades(), botSettings: getBotSettings() });
});

// 19. Staff/Owner Sync Onsite Trade Approval/Decline Back to Discord Ticket Channel
app.post('/api/discord/tickets/sync-status', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canManageTrades');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Owner or Trade Staff authentication required.' });
    return;
  }

  const tradeId = typeof req.body?.tradeId === 'string' ? req.body.tradeId.trim() : '';
  const action = req.body?.action;
  const handledBy =
    typeof req.body?.handledBy === 'string' && req.body.handledBy.trim()
      ? req.body.handledBy.trim().slice(0, 32)
      : caller.username || 'Owner';
  const holderRobloxUsername =
    typeof req.body?.holderRobloxUsername === 'string' && req.body.holderRobloxUsername.trim()
      ? req.body.holderRobloxUsername.trim().slice(0, 32)
      : 'littlechimp_og';

  if (!tradeId || (action !== 'in_trade' && action !== 'completed' && action !== 'declined')) {
    res.status(400).json({ error: 'Invalid tradeId or action.' });
    return;
  }

  await syncTicketStatusToDiscord(tradeId, action, handledBy, holderRobloxUsername);
  res.json({ ok: true, trade: getTradeTicket(tradeId) });
});

// 20. Staff/Owner Mark Discord-Confirmed Ticket as Settled in Firestore
app.post('/api/discord/tickets/mark-settled', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canManageTrades');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Owner or Trade Staff authentication required.' });
    return;
  }

  const tradeId = typeof req.body?.tradeId === 'string' ? req.body.tradeId.trim() : '';
  const updated = markTradeSettledInFirebase(tradeId);
  res.json({ ok: Boolean(updated), trade: updated });
});

// 20b. Owner / Staff Registered Users Directory, Roles, Inventory Editor & Moderation
app.get('/api/owner/users', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canAccessOwnerPanel');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Owner or Staff authentication required.' });
    return;
  }
  res.json({ users: listAllStoredUsers() });
});

app.post('/api/owner/users/sync', async (req, res) => {
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);
  const caller = await resolveStaffCaller(req);
  if (!fbToken && !caller) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const sanitizeSnapshotInput = (u: any, allowRoleFields: boolean) => {
    const uid = typeof u?.uid === 'string' ? u.uid.trim().slice(0, 128) : '';
    if (!uid) return null;
    const uname = typeof u?.robloxUsername === 'string' && u.robloxUsername.trim()
      ? u.robloxUsername.trim().slice(0, 32)
      : typeof u?.username === 'string' && u.username.trim()
        ? u.username.trim().slice(0, 32)
        : 'Player';
    const isOwnerTarget =
      (fbToken && uid === fbToken.uid && isOwnerEmailServer(fbToken.email, fbToken.emailVerified)) ||
      (Boolean(u?.isVerified) && uname.toLowerCase() === OWNER_ROBLOX_USERNAME);
    const existing = findStoredUserByUid(uid);

    return upsertRegisteredUserSnapshot({
      uid,
      authProvider:
        u?.authProvider === 'discord'
          ? 'discord'
          : u?.authProvider === 'roblox'
            ? 'roblox'
            : uid.startsWith('discord_')
              ? 'discord'
              : uid.startsWith('roblox_')
                ? 'roblox'
                : 'google',
      robloxId: Math.max(0, Math.round(Number(u?.robloxId) || 0)),
      robloxUsername: uname,
      displayName: typeof u?.displayName === 'string' ? u.displayName.slice(0, 48) : uname,
      avatarUrl: typeof u?.avatarUrl === 'string' ? u.avatarUrl.slice(0, 512) : '',
      email: typeof u?.email === 'string' ? u.email.slice(0, 120) : undefined,
      rank: isOwnerTarget
        ? 'Owner'
        : allowRoleFields && u?.role
          ? normalizeRoleServer(u.role)
          : existing?.role || normalizeRoleServer(u?.rank),
      role: isOwnerTarget
        ? 'Owner'
        : allowRoleFields && u?.role
          ? normalizeRoleServer(u.role)
          : existing?.role || normalizeRoleServer(u?.rank),
      permissions: isOwnerTarget
        ? defaultPermissionsForRoleServer('Owner')
        : allowRoleFields && u?.permissions
          ? u.permissions
          : existing?.permissions,
      gems: Math.max(0, Math.round(Number(u?.gems) || 0)),
      inventory: Array.isArray(u?.inventory) ? u.inventory.slice(0, 100).map(sanitizeStoredPet) : [],
      totalWagered: Math.max(0, Math.round(Number(u?.totalWagered) || 0)),
      netProfit: Math.round(Number(u?.netProfit) || 0),
      biggestWin: Math.max(0, Math.round(Number(u?.biggestWin) || 0)),
      played: Math.max(0, Math.round(Number(u?.played) || 0)),
      won: Math.max(0, Math.round(Number(u?.won) || 0)),
      lost: Math.max(0, Math.round(Number(u?.lost) || 0)),
      isVerified: Boolean(u?.isVerified),
      verificationMethod: typeof u?.verificationMethod === 'string' ? u.verificationMethod.slice(0, 64) : undefined,
      discordId: typeof u?.discordId === 'string' ? u.discordId.slice(0, 32) : undefined,
      discordUsername: typeof u?.discordUsername === 'string' ? u.discordUsername.slice(0, 64) : undefined,
      discordAvatarUrl: typeof u?.discordAvatarUrl === 'string' ? u.discordAvatarUrl.slice(0, 512) : undefined,
      discordGuildJoined: typeof u?.discordGuildJoined === 'boolean' ? u.discordGuildJoined : undefined,
      ...(allowRoleFields
        ? {
            isMuted: typeof u?.isMuted === 'boolean' ? u.isMuted : undefined,
            mutedUntilMs: typeof u?.mutedUntilMs === 'number' ? u.mutedUntilMs : undefined,
            muteReason: typeof u?.muteReason === 'string' ? u.muteReason.slice(0, 160) : undefined,
            isBanned: typeof u?.isBanned === 'boolean' ? u.isBanned : undefined,
            banReason: typeof u?.banReason === 'string' ? u.banReason.slice(0, 160) : undefined,
            warnings: Array.isArray(u?.warnings) ? u.warnings : undefined,
          }
        : {}),
    });
  };

  if (Array.isArray(req.body?.users) && caller?.allowed) {
    for (const item of req.body.users.slice(0, 100)) {
      sanitizeSnapshotInput(item, true);
    }
    res.json({ ok: true, users: listAllStoredUsers() });
    return;
  }

  if (req.body?.user && fbToken && req.body.user.uid === fbToken.uid) {
    const saved = sanitizeSnapshotInput(req.body.user, false);
    res.json({ ok: true, user: saved });
    return;
  }

  res.status(403).json({ error: 'Insufficient permissions to sync user directory.' });
});

app.post('/api/owner/users/:uid/role', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canManageRoles');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Role management permission required.' });
    return;
  }
  const targetUid = String(req.params.uid || '').trim();
  const nextRole = normalizeRoleServer(req.body?.role);
  if (nextRole === 'Owner' && !caller.isOwner) {
    res.status(403).json({ error: 'Only Owners can assign the Owner role.' });
    return;
  }
  const rawPerms = req.body?.permissions || {};
  const defaults = defaultPermissionsForRoleServer(nextRole);
  const nextPerms: StoredUserPermissions = {
    canMute: typeof rawPerms.canMute === 'boolean' ? rawPerms.canMute : defaults.canMute,
    canWarn: typeof rawPerms.canWarn === 'boolean' ? rawPerms.canWarn : defaults.canWarn,
    canBan: typeof rawPerms.canBan === 'boolean' ? rawPerms.canBan : defaults.canBan,
    canManageInventory:
      typeof rawPerms.canManageInventory === 'boolean'
        ? rawPerms.canManageInventory
        : defaults.canManageInventory,
    canManageTrades:
      typeof rawPerms.canManageTrades === 'boolean'
        ? rawPerms.canManageTrades
        : defaults.canManageTrades,
    canManageRoles:
      typeof rawPerms.canManageRoles === 'boolean' ? rawPerms.canManageRoles : defaults.canManageRoles,
    canAccessOwnerPanel:
      typeof rawPerms.canAccessOwnerPanel === 'boolean'
        ? rawPerms.canAccessOwnerPanel
        : defaults.canAccessOwnerPanel,
  };
  if (nextRole === 'Owner') {
    Object.assign(nextPerms, defaultPermissionsForRoleServer('Owner'));
  }

  const updated = updateStoredUserFields(targetUid, {
    role: nextRole,
    rank: nextRole,
    permissions: nextPerms,
  });
  if (!updated) {
    res.status(404).json({ error: 'User not found in directory.' });
    return;
  }
  res.json({ ok: true, user: updated });
});

app.post('/api/owner/users/:uid/inventory', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canManageInventory');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Inventory management permission required.' });
    return;
  }
  const targetUid = String(req.params.uid || '').trim();
  const action = req.body?.action === 'remove' ? 'remove' : 'add';
  const petOrId =
    action === 'add'
      ? req.body?.pet
      : typeof req.body?.petId === 'string'
        ? req.body.petId.trim()
        : '';
  if (action === 'add' && (!petOrId || typeof petOrId !== 'object')) {
    res.status(400).json({ error: 'Valid pet payload required.' });
    return;
  }
  if (action === 'remove' && !petOrId) {
    res.status(400).json({ error: 'petId required to remove an item.' });
    return;
  }
  const updatedUser = modifyStoredUserInventory(targetUid, action, petOrId);
  if (!updatedUser) {
    res.status(404).json({ error: 'User not found in directory.' });
    return;
  }
  res.json({ ok: true, user: updatedUser });
});

app.post('/api/owner/users/:uid/gems', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canManageInventory');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Inventory/Economy permission required.' });
    return;
  }
  const targetUid = String(req.params.uid || '').trim();
  const delta = Math.round(Number(req.body?.delta) || 0);
  if (!Number.isFinite(delta) || delta === 0) {
    res.status(400).json({ error: 'Non-zero gem delta required.' });
    return;
  }
  const updated = adjustStoredUserGems(targetUid, delta);
  if (!updated) {
    res.status(404).json({ error: 'User not found in directory.' });
    return;
  }
  res.json({ ok: true, user: updated });
});

app.post('/api/owner/users/:uid/mute', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canMute');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Mute permission required.' });
    return;
  }
  const targetUid = String(req.params.uid || '').trim();
  const muted = Boolean(req.body?.muted);
  const durationMinutes = Math.max(0, Math.round(Number(req.body?.durationMinutes) || 0));
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 160) : '';

  const updated = updateStoredUserFields(targetUid, {
    isMuted: muted,
    mutedUntilMs: muted && durationMinutes > 0 ? Date.now() + durationMinutes * 60_000 : 0,
    muteReason: muted ? reason || 'Muted by staff' : '',
  });
  if (!updated) {
    res.status(404).json({ error: 'User not found in directory.' });
    return;
  }
  res.json({ ok: true, user: updated });
});

app.post('/api/owner/users/:uid/ban', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canBan');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Ban permission required.' });
    return;
  }
  const targetUid = String(req.params.uid || '').trim();
  const existing = findStoredUserByUid(targetUid);
  if (existing && (existing.role === 'Owner' || existing.rank === 'Owner')) {
    res.status(403).json({ error: 'Cannot ban an Owner account.' });
    return;
  }
  const banned = Boolean(req.body?.banned);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 160) : '';

  const updated = updateStoredUserFields(targetUid, {
    isBanned: banned,
    banReason: banned ? reason || 'Banned by staff' : '',
  });
  if (!updated) {
    res.status(404).json({ error: 'User not found in directory.' });
    return;
  }
  res.json({ ok: true, user: updated });
});

app.post('/api/owner/users/:uid/warn', async (req, res) => {
  const caller = await resolveStaffCaller(req, 'canWarn');
  if (!caller || !caller.allowed) {
    res.status(403).json({ error: 'Warn permission required.' });
    return;
  }
  const targetUid = String(req.params.uid || '').trim();
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
  if (!reason) {
    res.status(400).json({ error: 'Warning reason cannot be empty.' });
    return;
  }
  const sendDiscordDm = Boolean(req.body?.sendDiscordDm);
  const existing = findStoredUserByUid(targetUid);
  const targetDiscordId =
    (typeof req.body?.discordId === 'string' && /^\d{15,22}$/.test(req.body.discordId.trim())
      ? req.body.discordId.trim()
      : existing?.discordId) || undefined;

  let dmResult: { sent: boolean; error?: string } = { sent: false };
  if (sendDiscordDm) {
    if (!targetDiscordId) {
      dmResult = { sent: false, error: 'User has not linked a Discord account yet.' };
    } else {
      dmResult = await sendDiscordWarningDM(targetDiscordId, {
        targetUsername: existing?.robloxUsername || targetUid,
        reason,
        issuedBy: caller.username,
      });
    }
  }

  const warning: StoredUserWarning = {
    id: `warn-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    reason,
    issuedBy: caller.username,
    issuedAtMs: Date.now(),
    sentToDiscord: dmResult.sent,
    discordDeliveryNote: dmResult.error,
  };

  const prevWarnings = Array.isArray(existing?.warnings) ? existing.warnings : [];
  const updated = updateStoredUserFields(targetUid, {
    warnings: [warning, ...prevWarnings].slice(0, 50),
  });
  if (!updated) {
    res.status(404).json({ error: 'User not found in directory.' });
    return;
  }
  res.json({ ok: true, user: updated, warning, dmResult });
});

// 21. Server-Backed Chat Feed for Discord / Non-Google Authenticated Users
interface ServerChatMsg {
  id: string;
  uid: string;
  userId: number;
  username: string;
  level: number;
  rankColor: string;
  avatarUrl?: string;
  text: string;
  timestampMs: number;
  isOwner?: boolean;
  replyTo?: { username: string; snippet: string } | null;
}

const serverChatFeed: ServerChatMsg[] = [];

app.get('/api/discord/chat', (_req, res) => {
  res.json({
    messages: serverChatFeed.slice(-40).map((m) => ({
      ...m,
      timestamp: new Date(m.timestampMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    })),
  });
});

app.post('/api/discord/chat', async (req, res) => {
  const discordSid = getDiscordSessionId(req);
  const discordSession = getDiscordSession(discordSid);
  const robloxSid = getRobloxSessionId(req);
  const robloxSession = getRobloxSession(robloxSid);
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);

  if (!req.headers.authorization && !isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  if (!discordSession && !robloxSession && !fbToken) {
    res.status(401).json({ error: 'Please sign in with Google, Discord, or Roblox to chat.' });
    return;
  }

  const rawText = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 200) : '';
  if (!rawText) {
    res.status(400).json({ error: 'Message text cannot be empty.' });
    return;
  }

  const dProfile = discordSession ? getDiscordProfile(discordSession.discordUser.id) : null;
  const rProfile = robloxSession ? getRobloxProfile(robloxSession.robloxId) : null;
  const uid =
    fbToken?.uid ||
    (discordSession ? `discord_${discordSession.discordUser.id}` : `roblox_${robloxSession!.robloxId}`);
  const storedUser = findStoredUserByUid(uid);

  if (storedUser?.isBanned) {
    res.status(403).json({
      error: `Your account is suspended${storedUser.banReason ? `: ${storedUser.banReason}` : '.'}`,
    });
    return;
  }
  if (
    storedUser?.isMuted &&
    (!storedUser.mutedUntilMs || storedUser.mutedUntilMs > Date.now())
  ) {
    res.status(403).json({
      error: `You are muted from live chat${storedUser.muteReason ? ` (${storedUser.muteReason})` : '.'}`,
    });
    return;
  }

  const username =
    storedUser?.robloxUsername ||
    dProfile?.robloxUsername ||
    discordSession?.discordUser.username ||
    robloxSession?.robloxUsername ||
    (fbToken?.email ? fbToken.email.split('@')[0] : null) ||
    'Player';
  const userId = dProfile?.robloxId || robloxSession?.robloxId || 0;
  const avatarUrl =
    storedUser?.avatarUrl ||
    dProfile?.avatarUrl ||
    discordSession?.discordUser.avatarUrl ||
    robloxSession?.avatarUrl ||
    undefined;
  const isOwnerSpeaker =
    isOwnerEmailServer(fbToken?.email, fbToken?.emailVerified) ||
    (Boolean(robloxSession) && robloxSession!.robloxUsername.toLowerCase() === OWNER_ROBLOX_USERNAME) ||
    storedUser?.role === 'Owner' ||
    rProfile?.role === 'Owner' ||
    dProfile?.role === 'Owner';

  const msg: ServerChatMsg = {
    id: `dc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    uid,
    userId,
    username: String(username).slice(0, 32),
    level: 1,
    rankColor: isOwnerSpeaker ? '#fbbf24' : '#38bdf8',
    avatarUrl,
    text: rawText,
    timestampMs: Date.now(),
    isOwner: isOwnerSpeaker,
    replyTo:
      req.body?.replyTo && typeof req.body.replyTo.username === 'string'
        ? {
            username: String(req.body.replyTo.username).slice(0, 32),
            snippet: String(req.body.replyTo.snippet || '').slice(0, 80),
          }
        : null,
  };

  serverChatFeed.push(msg);
  if (serverChatFeed.length > 60) serverChatFeed.splice(0, serverChatFeed.length - 60);

  res.json({
    ok: true,
    message: {
      ...msg,
      timestamp: new Date(msg.timestampMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    },
  });
});

// 22. Owner-Only Live Rain Pool (starts OFF; only Owner can launch/stop; zero automatic cycles)
interface RainStateInternal {
  active: boolean;
  startedBy: string | null;
  potGems: number;
  endsAtMs: number;
  participants: Map<string, { uid: string; username: string }>;
  lastWinnerUsername: string | null;
  lastPotGems: number;
}

const rainState: RainStateInternal = {
  active: false,
  startedBy: null,
  potGems: 0,
  endsAtMs: 0,
  participants: new Map(),
  lastWinnerUsername: null,
  lastPotGems: 0,
};

function finalizeRainIfExpired() {
  if (!rainState.active) return;
  const now = Date.now();
  if (now < rainState.endsAtMs) return;

  if (rainState.participants.size > 0) {
    const arr = Array.from(rainState.participants.values());
    const winner = arr[crypto.randomInt(0, arr.length)];
    rainState.lastWinnerUsername = winner.username;
    rainState.lastPotGems = rainState.potGems;
    serverChatFeed.push({
      id: `rain_end_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      uid: 'system_rain',
      userId: 0,
      username: '99flip Rain',
      level: 1,
      rankColor: '#fbbf24',
      text: `Rain Pool ended! Winner: @${winner.username} (${rainState.potGems.toLocaleString()} Gems).`,
      timestampMs: now,
      isOwner: true,
    });
    if (serverChatFeed.length > 60) serverChatFeed.splice(0, serverChatFeed.length - 60);
  }

  rainState.active = false;
  rainState.startedBy = null;
  rainState.potGems = 0;
  rainState.endsAtMs = 0;
  rainState.participants.clear();
}

function serializeRainState(callerUid: string) {
  return {
    active: rainState.active,
    startedBy: rainState.startedBy,
    potGems: rainState.potGems,
    endsAtMs: rainState.endsAtMs,
    participantsCount: rainState.participants.size,
    joined: callerUid ? rainState.participants.has(callerUid) : false,
    lastWinnerUsername: rainState.lastWinnerUsername,
    lastPotGems: rainState.lastPotGems,
  };
}

app.get('/api/rain/status', async (req, res) => {
  finalizeRainIfExpired();
  const discordSid = getDiscordSessionId(req);
  const discordSession = getDiscordSession(discordSid);
  const robloxSid = getRobloxSessionId(req);
  const robloxSession = getRobloxSession(robloxSid);
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);

  const callerUid =
    fbToken?.uid ||
    (discordSession
      ? `discord_${discordSession.discordUser.id}`
      : robloxSession
        ? `roblox_${robloxSession.robloxId}`
        : '');

  res.json(serializeRainState(callerUid));
});

app.post('/api/rain/start', async (req, res) => {
  if (!req.headers.authorization && !isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const caller = await resolveStaffCaller(req);
  if (!caller || !caller.isOwner) {
    res.status(403).json({ error: 'Only the Owner can launch a Rain Pool.' });
    return;
  }

  const potGems = Math.round(Number(req.body?.potGems) || 0);
  const durationMinutes = Math.min(60, Math.max(1, Math.round(Number(req.body?.durationMinutes) || 15)));
  if (!Number.isFinite(potGems) || potGems < 1000 || potGems > 100_000_000_000) {
    res.status(400).json({ error: 'Enter a Rain Pool amount between 1,000 and 100B Gems.' });
    return;
  }

  const now = Date.now();
  rainState.active = true;
  rainState.startedBy = caller.username;
  rainState.potGems = potGems;
  rainState.endsAtMs = now + durationMinutes * 60 * 1000;
  rainState.participants.clear();

  serverChatFeed.push({
    id: `rain_start_${now}_${crypto.randomBytes(2).toString('hex')}`,
    uid: caller.uid,
    userId: 0,
    username: caller.username,
    level: 1,
    rankColor: '#fbbf24',
    text: `Started an Owner Rain Pool (${potGems.toLocaleString()} Gems · ${durationMinutes}m)! Click Join above chat to enter.`,
    timestampMs: now,
    isOwner: true,
  });
  if (serverChatFeed.length > 60) serverChatFeed.splice(0, serverChatFeed.length - 60);

  res.json({
    ok: true,
    ...serializeRainState(caller.uid),
  });
});

app.post('/api/rain/stop', async (req, res) => {
  if (!req.headers.authorization && !isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  const caller = await resolveStaffCaller(req);
  if (!caller || !caller.isOwner) {
    res.status(403).json({ error: 'Only the Owner can stop the Rain Pool.' });
    return;
  }

  if (rainState.active && rainState.participants.size > 0) {
    const arr = Array.from(rainState.participants.values());
    const winner = arr[crypto.randomInt(0, arr.length)];
    rainState.lastWinnerUsername = winner.username;
    rainState.lastPotGems = rainState.potGems;
  }

  rainState.active = false;
  rainState.startedBy = null;
  rainState.potGems = 0;
  rainState.endsAtMs = 0;
  rainState.participants.clear();

  res.json({
    ok: true,
    ...serializeRainState(caller.uid),
  });
});

app.post('/api/rain/join', async (req, res) => {
  finalizeRainIfExpired();
  const discordSid = getDiscordSessionId(req);
  const discordSession = getDiscordSession(discordSid);
  const robloxSid = getRobloxSessionId(req);
  const robloxSession = getRobloxSession(robloxSid);
  const fbToken = await verifyFirebaseBearerToken(req.headers.authorization);

  if (!req.headers.authorization && !isAllowedRequestOrigin(req.headers.origin, req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }

  if (!discordSession && !robloxSession && !fbToken) {
    res.status(401).json({ error: 'Sign in with Google or Discord to join the Rain Pool.' });
    return;
  }

  if (!rainState.active || Date.now() >= rainState.endsAtMs) {
    res.status(400).json({ error: 'No Owner Rain Pool is currently active.' });
    return;
  }

  const dProfile = discordSession ? getDiscordProfile(discordSession.discordUser.id) : null;
  const uid =
    fbToken?.uid ||
    (discordSession ? `discord_${discordSession.discordUser.id}` : `roblox_${robloxSession!.robloxId}`);
  const storedUser = findStoredUserByUid(uid);
  if (storedUser?.isBanned) {
    res.status(403).json({
      error: `Your account is suspended${storedUser.banReason ? `: ${storedUser.banReason}` : '.'}`,
    });
    return;
  }
  const username =
    storedUser?.robloxUsername ||
    dProfile?.robloxUsername ||
    discordSession?.discordUser.username ||
    robloxSession?.robloxUsername ||
    (fbToken?.email ? fbToken.email.split('@')[0] : null) ||
    'Player';

  if (!rainState.participants.has(uid)) {
    rainState.participants.set(uid, { uid, username: String(username).slice(0, 32) });
  }

  res.json({
    ok: true,
    ...serializeRainState(uid),
  });
});

async function startServer() {
  initDiscordBot().catch((err) => console.error('Discord bot boot error:', err));

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`99flip server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env['VERCEL']) {
  startServer();
}

export { app };
export default app;

