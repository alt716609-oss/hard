import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Gamepad2,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { DISCORD_INVITE_URL } from '../../data/mockData';
import {
  fetchDiscordConfigStatus,
  prepareDirectDiscordTabFlow,
  type DiscordConfigStatus,
  type DiscordSessionPayload,
} from '../../lib/discordOAuth';
import {
  lookupRobloxAccount,
  setRobloxSessionToken,
  verifyRobloxBioRequest,
  type RobloxSessionPayload,
} from '../../lib/robloxAuth';
import { playClick } from '../../lib/soundFx';
import { AvatarImage } from '../Icons';
import { ModalShell } from './ModalShell';

interface LookedUpUser {
  id: number;
  name: string;
  displayName: string;
  hasVerifiedBadge: boolean;
  created: string | null;
  avatarUrl: string | null;
}

interface DiagnosticItem {
  endpoint: string;
  status: number;
  bioReturned: boolean;
  note: string;
}

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  isSignedIn: boolean;
  fbSignedIn: boolean;
  firebaseEmail?: string | null;
  discordUsername?: string | null;
  discordAvatarUrl?: string | null;
  discordGuildJoined?: boolean;
  discordGuildJoinStatus?: 'joined' | 'already_member' | 'skipped' | 'error';
  discordGuildJoinError?: string | null;
  robloxId?: number;
  robloxUsername?: string | null;
  isRobloxVerified?: boolean;
  verificationMethod?: string;
  onGoogleSignIn: () => Promise<void>;
  onDiscordSignIn: () => Promise<void>;
  onDiscordSessionConnected?: (payload: DiscordSessionPayload) => Promise<void> | void;
  onRobloxBioSignIn: (payload: RobloxSessionPayload) => Promise<void>;
  onRetryGuildJoin: () => Promise<void>;
  onLinkRoblox: (data: {
    robloxId: number;
    robloxUsername: string;
    displayName: string;
    avatarUrl: string;
    isVerified: boolean;
    verificationMethod: string;
  }) => Promise<void>;
}

export function AuthModal({
  open,
  onClose,
  isSignedIn,
  fbSignedIn,
  firebaseEmail,
  discordUsername,
  discordAvatarUrl,
  discordGuildJoined,
  discordGuildJoinStatus,
  discordGuildJoinError,
  robloxId,
  robloxUsername,
  isRobloxVerified,
  verificationMethod,
  onGoogleSignIn,
  onDiscordSignIn,
  onDiscordSessionConnected,
  onRobloxBioSignIn,
  onRetryGuildJoin,
  onLinkRoblox,
}: AuthModalProps) {
  const [signingInGoogle, setSigningInGoogle] = useState(false);
  const [signingInDiscord, setSigningInDiscord] = useState(false);
  const [retryingJoin, setRetryingJoin] = useState(false);
  const [showSafestDetails, setShowSafestDetails] = useState(false);
  const [robloxSignInMode, setRobloxSignInMode] = useState(false);

  const [usernameInput, setUsernameInput] = useState('');
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [savingLink, setSavingLink] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookedUp, setLookedUp] = useState<LookedUpUser | null>(null);
  const [challengeCode, setChallengeCode] = useState<string>('');
  const [challengeToken, setChallengeToken] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [copiedCallback, setCopiedCallback] = useState(false);
  const [diagnostics, setDiagnostics] = useState<DiagnosticItem[]>([]);
  const [bioHiddenNotice, setBioHiddenNotice] = useState<string | null>(null);
  const [configStatus, setConfigStatus] = useState<DiscordConfigStatus | null>(null);
  const [directDiscordHref, setDirectDiscordHref] = useState('/api/auth/start');
  const startDiscordTabPollRef = useRef<(() => void) | null>(null);
  const onDiscordConnectedRef = useRef(onDiscordSessionConnected);
  onDiscordConnectedRef.current = onDiscordSessionConnected;

  const isEmbeddedIframe =
    typeof window !== 'undefined' && (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

  const standaloneAppUrl = typeof window !== 'undefined' ? window.location.href : '/';

  useEffect(() => {
    if (!open) return;
    let active = true;
    let stopTabFlow: (() => void) | null = null;

    fetchDiscordConfigStatus()
      .then((status) => {
        if (active) setConfigStatus(status);
      })
      .catch(() => {});

    if (!discordUsername) {
      prepareDirectDiscordTabFlow((payload) => {
        if (!active) return;
        void Promise.resolve(onDiscordConnectedRef.current?.(payload));
      })
        .then((flow) => {
          if (!active) {
            flow.stop();
            return;
          }
          stopTabFlow = flow.stop;
          startDiscordTabPollRef.current = flow.startPolling;
          setDirectDiscordHref(flow.href);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      startDiscordTabPollRef.current = null;
      stopTabFlow?.();
    };
  }, [open, discordUsername]);

  const handleReset = () => {
    setLookedUp(null);
    setChallengeCode('');
    setChallengeToken('');
    setError(null);
    setDiagnostics([]);
    setBioHiddenNotice(null);
  };

  const handleGoogleClick = async () => {
    playClick();
    setError(null);
    setSigningInGoogle(true);
    try {
      await onGoogleSignIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed. Please try again.');
    } finally {
      setSigningInGoogle(false);
    }
  };

  const handleDiscordClick = async () => {
    playClick();
    setError(null);
    setSigningInDiscord(true);
    try {
      await onDiscordSignIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Discord sign-in failed. Please try again.');
    } finally {
      setSigningInDiscord(false);
    }
  };

  const handleRetryJoinClick = async () => {
    playClick();
    setError(null);
    setRetryingJoin(true);
    try {
      await onRetryGuildJoin();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not auto-join Discord server.');
    } finally {
      setRetryingJoin(false);
    }
  };

  const handleCopyCallback = () => {
    const uri =
      configStatus?.redirectUri ||
      (typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : '');
    if (!uri) return;
    navigator.clipboard?.writeText(uri).catch(() => {});
    setCopiedCallback(true);
    setTimeout(() => setCopiedCallback(false), 1800);
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    playClick();
    setError(null);
    setBioHiddenNotice(null);
    setDiagnostics([]);
    setLoadingLookup(true);
    try {
      const result = await lookupRobloxAccount(usernameInput);
      if (result.ok === false) {
        setError(result.error);
        return;
      }
      setLookedUp(result.data.user);
      setChallengeCode(result.data.challengeCode);
      setChallengeToken(result.data.challengeToken || '');
    } finally {
      setLoadingLookup(false);
    }
  };

  const handleVerifyBio = async () => {
    if (!lookedUp) return;
    playClick();
    setVerifying(true);
    setError(null);
    setBioHiddenNotice(null);
    const isDirectSignIn = !isSignedIn;
    try {
      const result = await verifyRobloxBioRequest({
        userId: lookedUp.id,
        challengeCode,
        challengeToken: challengeToken || undefined,
        signIn: isDirectSignIn,
      });
      if (result.ok === false) {
        setError(result.error);
        return;
      }
      const data = result.data;
      if (Array.isArray(data.diagnostics)) {
        setDiagnostics(data.diagnostics);
      }

      if (data.verified) {
        setSavingLink(true);
        if (isDirectSignIn && data.connected) {
          if (typeof data.sessionToken === 'string' && data.sessionToken) {
            setRobloxSessionToken(data.sessionToken);
          }
          await onRobloxBioSignIn(data as RobloxSessionPayload);
          setSavingLink(false);
          setRobloxSignInMode(false);
          handleReset();
          onClose();
          return;
        }

        await onLinkRoblox({
          robloxId: lookedUp.id,
          robloxUsername: lookedUp.name,
          displayName: lookedUp.displayName,
          avatarUrl: lookedUp.avatarUrl || '',
          isVerified: true,
          verificationMethod: `Verified (${data.method})`,
        });
        setSavingLink(false);
        handleReset();
        onClose();
        return;
      }

      if (data.reason === 'BIO_HIDDEN_BY_ROBLOX_2026_API') {
        if (isDirectSignIn) {
          setError(
            'Roblox hid this bio from public checks. Set your Roblox About visibility to Everyone or sign in with Google / Discord first.'
          );
        } else {
          setBioHiddenNotice(data.message);
        }
      } else {
        setError(data.message || data.error || 'Verification code not found in your Roblox bio.');
      }
    } catch {
      setError('Error contacting Roblox Bio Verification API.');
    } finally {
      setVerifying(false);
      setSavingLink(false);
    }
  };

  const handleCopy = () => {
    navigator.clipboard?.writeText(challengeCode).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleLookupLink = async () => {
    if (!lookedUp || savingLink) return;
    playClick();
    setSavingLink(true);
    setError(null);
    try {
      await onLinkRoblox({
        robloxId: lookedUp.id,
        robloxUsername: lookedUp.name,
        displayName: lookedUp.displayName,
        avatarUrl: lookedUp.avatarUrl || '',
        isVerified: true,
        verificationMethod: 'Roblox Account Linked',
      });
      handleReset();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Roblox link.');
    } finally {
      setSavingLink(false);
    }
  };

  const callbackUrlDisplay =
    configStatus?.redirectUri ||
    (typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : '/auth/callback');

  const needsSetupBox = Boolean(configStatus && !configStatus.oauthConfigured);

  const renderRobloxVerificationForm = (isDirectSignIn: boolean) =>
    !lookedUp ? (
      <form
        onSubmit={handleLookup}
        className={`space-y-4 ${isSignedIn ? 'pt-2 border-t border-slate-800/80' : ''}`}
      >
        {isDirectSignIn && (
          <div className="flex items-center justify-between gap-2 pb-1">
            <button
              type="button"
              onClick={() => {
                playClick();
                setRobloxSignInMode(false);
                handleReset();
              }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All Sign-In Methods</span>
            </button>
            <span className="text-[11px] font-semibold text-emerald-400">
              No Roblox password needed
            </span>
          </div>
        )}

        {isDirectSignIn && (
          <div className="rounded-xl bg-[#080c14] border border-slate-800 p-3.5 text-xs text-slate-300 leading-relaxed space-y-1">
            <p className="font-bold text-white">Sign In with Roblox Bio Verification</p>
            <p className="text-[11px] text-slate-400">
              Paste a one-time phrase into your Roblox About bio to verify ownership. All Gems, PS99 Pets, and match stats save automatically under your Roblox ID and sync with Google or Discord anytime.
            </p>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">
            Roblox Username
          </label>
          <input
            type="text"
            value={usernameInput}
            onChange={(e) => setUsernameInput(e.target.value)}
            placeholder="e.g. littlechimp_og"
            required
            className="w-full bg-[#080c14] border border-slate-700 focus:border-sky-500 rounded-xl px-4 py-3 text-sm text-white placeholder-slate-500 focus:outline-none"
          />
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={loadingLookup || usernameInput.trim().length < 3}
          className="btn-emerald w-full disabled:opacity-50 text-slate-950 text-sm font-extrabold py-3 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
        >
          {loadingLookup ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Gamepad2 className="w-4 h-4" />
          )}
          <span>
            {loadingLookup
              ? 'Searching Roblox...'
              : isDirectSignIn
                ? 'Continue to Bio Code'
                : 'Look Up Roblox Account'}
          </span>
        </button>
      </form>
    ) : (
      <div className={`space-y-4 ${isSignedIn ? 'pt-2 border-t border-slate-800/80' : ''}`}>
        {isDirectSignIn && (
          <button
            type="button"
            onClick={() => {
              playClick();
              setRobloxSignInMode(false);
              handleReset();
            }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>All Sign-In Methods</span>
          </button>
        )}

        <div className="rounded-xl bg-[#080c14] border border-slate-800 p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <AvatarImage
              src={lookedUp.avatarUrl || undefined}
              username={lookedUp.name}
              sizeClass="w-12 h-12"
            />
            <div className="min-w-0">
              <p className="text-sm font-bold text-white truncate">{lookedUp.displayName}</p>
              <p className="text-xs text-slate-400 font-mono-num">
                @{lookedUp.name} · ID {lookedUp.id}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="text-xs text-sky-400 hover:underline cursor-pointer shrink-0"
          >
            Change
          </button>
        </div>

        <div className="rounded-xl bg-[#080c14] border border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-white">
              Paste this phrase into your Roblox About / Bio
            </span>
            <a
              href={`https://www.roblox.com/users/${lookedUp.id}/profile`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300"
            >
              <span>Open Profile</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          <div className="flex items-center justify-between gap-2 bg-[#101724] border border-slate-700 rounded-xl px-3.5 py-2.5">
            <code className="font-mono-num text-xs font-bold text-sky-300 select-all">
              {challengeCode}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-400">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {bioHiddenNotice && !isDirectSignIn && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 space-y-2.5">
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">{bioHiddenNotice}</p>
            </div>
            <button
              type="button"
              onClick={handleLookupLink}
              disabled={savingLink}
              className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-xs py-2.5 rounded-lg transition-colors cursor-pointer"
            >
              {savingLink
                ? 'Linking Account...'
                : `Link @${lookedUp.name} via Lookup`}
            </button>
          </div>
        )}

        {diagnostics.length > 0 && (
          <div className="rounded-xl bg-[#080c14] border border-slate-800 p-3 space-y-1.5">
            <p className="text-[11px] font-semibold text-slate-300">
              Roblox API Verification Check
            </p>
            {diagnostics.map((d, i) => (
              <div key={i} className="text-[11px] text-slate-400 flex items-start gap-2">
                <span className="font-mono-num text-slate-500 shrink-0">[{d.status}]</span>
                <span>
                  <strong className="text-slate-300">{d.endpoint}:</strong> {d.note}
                </span>
              </div>
            ))}
          </div>
        )}

        <button
          type="button"
          onClick={handleVerifyBio}
          disabled={verifying || savingLink}
          className="btn-emerald w-full disabled:opacity-50 text-slate-950 text-sm font-extrabold py-3 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
        >
          {verifying || savingLink ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <CheckCircle2 className="w-4 h-4" />
          )}
          <span>
            {verifying
              ? 'Checking Roblox Bio...'
              : isDirectSignIn
                ? 'Verify Bio & Sign In'
                : 'Verify Bio & Link'}
          </span>
        </button>
      </div>
    );

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={isSignedIn ? 'Account Verification & Links' : 'Sign In to 99flip'}
      subtitle={
        isSignedIn
          ? 'Manage Google Cloud Sync, Discord verification, and Roblox bio link.'
          : 'All methods save your Gems, PS99 Pets, and match progress automatically.'
      }
      maxWidthClass="max-w-lg"
    >
      <div className="p-6 space-y-5">
        {needsSetupBox && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3.5 text-xs text-amber-200 space-y-2">
            <div className="flex items-start gap-2">
              <Wrench className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-amber-300">Discord OAuth Secrets Missing</p>
                <p className="text-[11px] text-amber-100/80 mt-0.5 leading-relaxed">
                  Add <code className="font-mono-num text-white">DISCORD_CLIENT_ID</code> and{' '}
                  <code className="font-mono-num text-white">DISCORD_CLIENT_SECRET</code> in AI Studio Secrets, and register this Redirect URI in the Discord Developer Portal:
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 bg-[#080c14] border border-amber-500/30 rounded-lg px-2.5 py-2">
              <code className="font-mono-num text-[11px] text-sky-300 truncate select-all">
                {callbackUrlDisplay}
              </code>
              <button
                type="button"
                onClick={handleCopyCallback}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-white cursor-pointer shrink-0"
              >
                {copiedCallback ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {!isSignedIn ? (
          robloxSignInMode ? (
            renderRobloxVerificationForm(true)
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl bg-[#080c14] border border-slate-800 p-4 text-xs text-slate-300 leading-relaxed space-y-1.5">
                <p>
                  <strong className="text-white">Google Sign-In (Recommended):</strong> Permanent Google Cloud save across devices, full Live PvP Dice Duels, Coinflip &amp; Jackpot access.
                </p>
                <p className="text-slate-400">
                  Or sign in directly with <strong className="text-slate-200">Discord</strong> (auto-joins server &amp; tickets) or <strong className="text-slate-200">Roblox Bio Verification</strong> (no password needed).
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 space-y-2">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                  {(error.toLowerCase().includes('unauthorized') ||
                    error.toLowerCase().includes('domain')) &&
                    typeof window !== 'undefined' && (
                      <div className="pt-2 border-t border-rose-500/20 text-[11px] text-amber-200/95">
                        Add <code className="font-mono-num text-white bg-black/40 px-1.5 py-0.5 rounded">{window.location.hostname}</code> in{' '}
                        <strong>Firebase Console → Authentication → Settings → Authorized domains</strong> so Google Sign-In works on this host.
                      </div>
                    )}
                  {!needsSetupBox &&
                    (error.toLowerCase().includes('discord') ||
                      error.toLowerCase().includes('redirect') ||
                      error.toLowerCase().includes('oauth')) && (
                      <div className="pt-2 border-t border-rose-500/20 space-y-1.5">
                        <p className="text-[11px] text-rose-200/90">
                          Make sure this exact Redirect URI is saved in Discord Developer Portal → OAuth2 → Redirects:
                        </p>
                        <div className="flex items-center justify-between gap-2 bg-[#080c14] border border-rose-500/30 rounded-lg px-2.5 py-1.5">
                          <code className="font-mono-num text-[11px] text-sky-300 truncate select-all">
                            {callbackUrlDisplay}
                          </code>
                          <button
                            type="button"
                            onClick={handleCopyCallback}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-300 hover:text-white cursor-pointer shrink-0"
                          >
                            {copiedCallback ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-400">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              )}

              <div className="space-y-2.5">
                {/* Primary Auth Methods: Google & Discord */}
                <button
                  type="button"
                  onClick={handleGoogleClick}
                  disabled={signingInGoogle || signingInDiscord}
                  className="btn-emerald w-full disabled:opacity-50 text-slate-950 text-sm font-extrabold py-3 px-4 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
                >
                  {signingInGoogle ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <LogIn className="w-4 h-4" />
                  )}
                  <span>{signingInGoogle ? 'Signing in with Google...' : 'Continue with Google'}</span>
                </button>

                {(isEmbeddedIframe || (error && error.toLowerCase().includes('google'))) && (
                  <a
                    href={standaloneAppUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-surface w-full text-emerald-300 text-xs font-semibold py-2 px-3 rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Google 403 or blocked in preview? Open App in New Tab to Sign In</span>
                  </a>
                )}

                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={handleDiscordClick}
                    disabled={signingInDiscord || signingInGoogle}
                    className="btn-discord w-full disabled:opacity-50 text-white text-sm font-bold py-3 px-4 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {signingInDiscord ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <MessageSquare className="w-4 h-4" />
                    )}
                    <span>
                      {signingInDiscord ? 'Verifying Discord...' : 'Continue with Discord'}
                    </span>
                  </button>

                  <a
                    href={directDiscordHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => startDiscordTabPollRef.current?.()}
                    className="btn-surface w-full text-[#9aa8ff] text-xs font-semibold py-2 px-3 rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open Discord OAuth in New Tab (if popup closes early)</span>
                  </a>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    playClick();
                    setError(null);
                    setRobloxSignInMode(true);
                  }}
                  disabled={signingInDiscord || signingInGoogle}
                  className="btn-surface w-full disabled:opacity-50 text-slate-200 text-sm font-semibold py-3 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Gamepad2 className="w-4 h-4 text-emerald-400" />
                  <span>Sign in with Roblox Bio Verification</span>
                </button>

                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      playClick();
                      setShowSafestDetails((prev) => !prev);
                    }}
                    aria-expanded={showSafestDetails}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{showSafestDetails ? 'Hide security details' : 'Account security details'}</span>
                  </button>
                </div>

                {showSafestDetails && (
                  <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3.5 text-xs text-emerald-100 space-y-1.5 animate-modal-enter">
                    <div className="flex items-start gap-2">
                      <Lock className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      <ul className="text-[11px] text-emerald-100/85 space-y-1 list-disc pl-4">
                        <li>Zero Roblox password or cookie ever asked — encrypted OAuth2 only.</li>
                        <li>Both Google and Discord sessions link and sync your saved Gems &amp; Pets.</li>
                      </ul>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        ) : (
          <div className="space-y-4">
            {/* Persistent Connection Status Cards */}
            <div className="space-y-2">
              {fbSignedIn && firebaseEmail ? (
                <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <span>Google Cloud Sync (Safest)</span>
                  </span>
                  <span className="font-mono-num truncate max-w-[200px]">{firebaseEmail}</span>
                </div>
              ) : (
                <div className="rounded-xl bg-[#080c14] border border-rose-500/35 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white flex items-center gap-1.5">
                        <span>Connect Google for Live PvP Arena</span>
                        <span className="text-[10px] font-bold text-emerald-300 bg-emerald-500/15 border border-emerald-500/35 px-1.5 py-0.5 rounded">
                          Safest
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Syncs your saved Gems, Pets &amp; stats to Google Cloud for live PvP duels.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleGoogleClick}
                      disabled={signingInGoogle}
                      className="bg-[#e11d48] hover:bg-[#f43f5e] disabled:opacity-50 text-white text-xs font-semibold px-3.5 py-2 rounded-lg flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      {signingInGoogle ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <LogIn className="w-3.5 h-3.5" />
                      )}
                      <span>{signingInGoogle ? 'Connecting...' : 'Connect Google'}</span>
                    </button>
                  </div>
                  {(isEmbeddedIframe || (error && error.toLowerCase().includes('google'))) && (
                    <a
                      href={standaloneAppUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full bg-[#101827] hover:bg-[#17243b] border border-emerald-500/30 text-emerald-300 text-[11px] font-semibold py-1.5 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Google 403 in preview? Open App in New Tab to Connect</span>
                    </a>
                  )}
                </div>
              )}

              {error &&
                (error.toLowerCase().includes('discord') ||
                  error.toLowerCase().includes('redirect') ||
                  error.toLowerCase().includes('oauth') ||
                  error.toLowerCase().includes('popup')) && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                    <div className="pt-2 border-t border-rose-500/20 space-y-1.5">
                      <p className="text-[11px] text-rose-200/90">
                        Required Discord OAuth2 Redirect URI:
                      </p>
                      <div className="flex items-center justify-between gap-2 bg-[#080c14] border border-rose-500/30 rounded-lg px-2.5 py-1.5">
                        <code className="font-mono-num text-[11px] text-sky-300 truncate select-all">
                          {callbackUrlDisplay}
                        </code>
                        <button
                          type="button"
                          onClick={handleCopyCallback}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-300 hover:text-white cursor-pointer shrink-0"
                        >
                          {copiedCallback ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span className="text-emerald-400">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

              {discordUsername ? (
                <div className="rounded-xl bg-[#5865F2]/15 border border-[#5865F2]/40 p-3 text-xs text-indigo-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {discordAvatarUrl ? (
                        <img
                          src={discordAvatarUrl}
                          alt={discordUsername}
                          referrerPolicy="no-referrer"
                          className="w-7 h-7 rounded-full border border-[#7c88ff]/50 shrink-0"
                        />
                      ) : (
                        <MessageSquare className="w-4 h-4 text-[#7c88ff] shrink-0" />
                      )}
                      <span className="truncate">
                        Discord: <strong className="text-white">@{discordUsername}</strong>
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`text-[11px] font-semibold ${
                          discordGuildJoined ? 'text-emerald-400' : 'text-amber-300'
                        }`}
                      >
                        {discordGuildJoined ? 'In Server ✓' : 'Verified'}
                      </span>
                      <button
                        type="button"
                        onClick={handleDiscordClick}
                        disabled={signingInDiscord}
                        className="text-[11px] text-indigo-300 hover:text-white underline cursor-pointer"
                      >
                        {signingInDiscord ? 'Syncing...' : 'Re-verify'}
                      </button>
                    </div>
                  </div>

                  {!discordGuildJoined && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#5865F2]/30">
                      <p className="text-[11px] text-amber-200/90 flex-1 min-w-[180px]">
                        {discordGuildJoinError ||
                          (discordGuildJoinStatus === 'skipped'
                            ? 'Bot token or guild ID not set yet — use the invite link or retry after setup.'
                            : 'Not yet added to our Discord server.')}
                      </p>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={handleRetryJoinClick}
                          disabled={retryingJoin}
                          className="inline-flex items-center gap-1 bg-[#5865F2] hover:bg-[#6975ff] disabled:opacity-50 text-white text-[11px] font-semibold px-2.5 py-1.5 rounded-lg cursor-pointer"
                        >
                          {retryingJoin ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          <span>Retry Auto-Join</span>
                        </button>
                        <a
                          href={DISCORD_INVITE_URL}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 bg-[#080c14] hover:bg-slate-900 border border-slate-700 text-slate-200 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg"
                        >
                          <span>Invite</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl bg-[#080c14] border border-indigo-500/35 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white">Link Discord (Required for Deposits)</p>
                      <p className="text-[11px] text-slate-400">
                        Auto-joins our server &amp; enables Discord login for your progress.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleDiscordClick}
                      disabled={signingInDiscord}
                      className="bg-[#5865F2] hover:bg-[#6975ff] disabled:opacity-50 text-white text-xs font-semibold px-3.5 py-2 rounded-lg flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      {signingInDiscord ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <MessageSquare className="w-3.5 h-3.5" />
                      )}
                      <span>{signingInDiscord ? 'Linking...' : 'Verify Discord'}</span>
                    </button>
                  </div>
                  <a
                    href={directDiscordHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => startDiscordTabPollRef.current?.()}
                    className="w-full bg-[#141a30] hover:bg-[#1b2342] border border-[#5865F2]/35 text-[#9aa8ff] text-[11px] font-semibold py-1.5 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Open Discord OAuth in New Tab</span>
                  </a>
                </div>
              )}

              {robloxId && robloxId > 0 && isRobloxVerified && (
                <div className="px-3.5 py-2.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-xs text-sky-200 flex items-center justify-between gap-2">
                  <span className="truncate">
                    Roblox: <strong className="text-white">@{robloxUsername}</strong>{' '}
                    <span className="text-slate-400 font-mono-num">({robloxId})</span>
                  </span>
                  <span className="text-[11px] font-semibold text-emerald-400 shrink-0">
                    {verificationMethod || 'Bio Verified ✓'}
                  </span>
                </div>
              )}
            </div>

            {renderRobloxVerificationForm(false)}
          </div>
        )}
      </div>
    </ModalShell>
  );
}
