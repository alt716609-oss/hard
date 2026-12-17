import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  ChevronDown,
  Coins,
  Crown,
  Dices,
  Gamepad2,
  Gift,
  History,
  LogIn,
  LogOut,
  MessageSquare,
  Palette,
  Settings,
  ShieldCheck,
  Tag,
  Trophy,
  User,
  Volume2,
  VolumeX,
  Wallet,
} from 'lucide-react';
import type { ActivePage, DiceDuelMode, NotificationItem, UserProfile } from '../types';
import { formatGems } from '../data/mockData';
import { computeLevelProgress } from '../lib/arenaMath';
import { playClick } from '../lib/soundFx';
import { AvatarImage, GemIcon, PS99FlipLogo } from './Icons';

interface NavbarProps {
  activePage: ActivePage;
  user: UserProfile | null;
  isOwner: boolean;
  staffPanelLabel?: string;
  petRapTotal: number;
  petCount: number;
  avatars: Record<number, string>;
  notifications: NotificationItem[];
  showHolidayLights: boolean;
  sfxMuted: boolean;
  chatOpen: boolean;
  onToggleSfx: () => void;
  onToggleDesktopChat: () => void;
  onToggleMobileChat: () => void;
  onNavigate: (page: ActivePage, duelMode?: DiceDuelMode) => void;
  onOpenWallet: () => void;
  onOpenProfileModal: () => void;
  onOpenFullProfile: () => void;
  onOpenTransactions: () => void;
  onOpenSettings: () => void;
  onOpenOwnerPanel: () => void;
  onOpenDiscordInfo: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
  onMarkAllRead: () => void;
}

export function Navbar({
  activePage,
  user,
  isOwner,
  staffPanelLabel = 'Owner Panel',
  petRapTotal,
  petCount,
  avatars,
  notifications,
  showHolidayLights,
  sfxMuted,
  chatOpen,
  onToggleSfx,
  onToggleDesktopChat,
  onToggleMobileChat,
  onNavigate,
  onOpenWallet,
  onOpenProfileModal,
  onOpenFullProfile,
  onOpenTransactions,
  onOpenSettings,
  onOpenOwnerPanel,
  onOpenDiscordInfo,
  onOpenAuth,
  onLogout,
  onMarkAllRead,
}: NavbarProps) {
  const [gamesOpen, setGamesOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const gamesRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);

  const unreadCount = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (gamesRef.current && !gamesRef.current.contains(e.target as Node)) {
        setGamesOpen(false);
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const avatarSrc = user ? user.avatarUrl || avatars[user.id] : undefined;
  const levelInfo = computeLevelProgress(user?.totalWagered || 0);

  return (
    <header className="relative z-40 shrink-0 bg-[#0d111c]/95 backdrop-blur-xl border-b border-white/[0.08] shadow-[0_12px_30px_rgba(2,6,23,0.65)]">
      {/* Slim Top Utility Strip */}
      <div className="h-8 px-3 sm:px-5 bg-[#080b12] border-b border-white/[0.06] flex items-center justify-between gap-3 text-[11px]">
        <div className="flex items-center gap-3 sm:gap-5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              playClick();
              onNavigate('wager-race');
            }}
            className={`inline-flex items-center gap-1.5 font-bold uppercase tracking-wide whitespace-nowrap transition-colors cursor-pointer ${
              activePage === 'wager-race'
                ? 'text-amber-300'
                : 'text-amber-400 hover:text-amber-300'
            }`}
          >
            <Trophy className="w-3.5 h-3.5" />
            <span>1T Christmas</span>
          </button>

          <button
            type="button"
            onClick={() => {
              playClick();
              onNavigate('rewards');
            }}
            className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap transition-colors cursor-pointer ${
              activePage === 'rewards' ? 'text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Tag className="w-3.5 h-3.5 text-sky-400" />
            <span>Promo codes</span>
          </button>

          <button
            type="button"
            onClick={() => {
              playClick();
              onNavigate('fairness');
            }}
            className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap transition-colors cursor-pointer ${
              activePage === 'fairness' ? 'text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>Fairness</span>
          </button>

          <button
            type="button"
            onClick={() => {
              playClick();
              onOpenDiscordInfo();
            }}
            className="inline-flex items-center gap-1.5 font-medium text-indigo-300 hover:text-indigo-200 whitespace-nowrap transition-colors cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Discord</span>
          </button>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0 text-slate-400 font-medium">
          <span className="hidden md:inline font-mono-num text-[10px] text-slate-500">
            100% PvP · PS99 RAP Synced
          </span>
          {isOwner && (
            <button
              type="button"
              onClick={() => {
                playClick();
                onOpenOwnerPanel();
              }}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                activePage === 'owner-panel'
                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20 hover:text-amber-200'
              }`}
            >
              <Crown className="w-3 h-3 shrink-0" />
              <span>{staffPanelLabel}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Header Bar */}
      <div className="h-14 sm:h-16 px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-4">
        {/* Left: Brand + GAMES Dropdown + REWARDS */}
        <div className="flex items-center gap-2 sm:gap-4 shrink-0">
          <button
            type="button"
            onClick={() => {
              playClick();
              onNavigate('home');
            }}
            aria-label="99flip Home"
            className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 rounded-lg shrink-0"
          >
            <PS99FlipLogo />
          </button>

          {/* GAMES Mega Dropdown */}
          <div className="relative" ref={gamesRef}>
            <button
              type="button"
              onClick={() => {
                playClick();
                setGamesOpen((prev) => !prev);
                setMenuOpen(false);
                setNotifOpen(false);
              }}
              aria-expanded={gamesOpen}
              className={`inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold uppercase tracking-wider transition-all cursor-pointer whitespace-nowrap btn-surface ${
                gamesOpen || activePage === 'dice-duels' || activePage === 'coinflip' || activePage === 'jackpot'
                  ? '!border-sky-400/50 !text-white'
                  : 'text-slate-200'
              }`}
            >
              <Gamepad2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-rose-400" />
              <span>Games</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${
                  gamesOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {gamesOpen && (
              <div className="fixed sm:absolute left-3 right-3 sm:left-0 sm:right-auto mt-2.5 sm:w-[400px] vault-card rounded-2xl p-3 grid grid-cols-2 gap-2.5 animate-modal-enter z-50">
                <button
                  type="button"
                  onClick={() => {
                    playClick();
                    setGamesOpen(false);
                    onNavigate('dice-duels', 'classic');
                  }}
                  className="group rounded-xl bg-[#1c2230] hover:bg-[#232b3d] border border-white/[0.06] hover:border-rose-500/45 p-3 text-left transition-all cursor-pointer flex items-center gap-3"
                >
                  <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/35 flex items-center justify-center shrink-0">
                    <Dices className="w-5 h-5 text-rose-400 group-hover:scale-105 transition-transform" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">Dice Duels</p>
                    <p className="text-[11px] text-slate-400 truncate">Classic 2v2 PvP</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    playClick();
                    setGamesOpen(false);
                    onNavigate('dice-duels', 'color');
                  }}
                  className="group rounded-xl bg-[#1c2230] hover:bg-[#232b3d] border border-white/[0.06] hover:border-purple-500/45 p-3 text-left transition-all cursor-pointer flex items-center gap-3"
                >
                  <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/35 flex items-center justify-center shrink-0">
                    <Palette className="w-5 h-5 text-purple-400 group-hover:scale-105 transition-transform" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">Color Dice</p>
                    <p className="text-[11px] text-slate-400 truncate">Pick colors &amp; win</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    playClick();
                    setGamesOpen(false);
                    onNavigate('coinflip');
                  }}
                  className="group rounded-xl bg-[#1c2230] hover:bg-[#232b3d] border border-white/[0.06] hover:border-sky-500/45 p-3 text-left transition-all cursor-pointer flex items-center gap-3"
                >
                  <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/35 flex items-center justify-center shrink-0">
                    <Coins className="w-5 h-5 text-sky-400 group-hover:scale-105 transition-transform" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">Coinflip</p>
                    <p className="text-[11px] text-slate-400 truncate">Ruby vs Sapphire</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    playClick();
                    setGamesOpen(false);
                    onNavigate('jackpot');
                  }}
                  className="group rounded-xl bg-[#1c2230] hover:bg-[#232b3d] border border-white/[0.06] hover:border-amber-500/45 p-3 text-left transition-all cursor-pointer flex items-center gap-3"
                >
                  <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
                    <Crown className="w-5 h-5 text-amber-400 group-hover:scale-105 transition-transform" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">Jackpot Vault</p>
                    <p className="text-[11px] text-slate-400 truncate">Multi-player pot</p>
                  </div>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              playClick();
              onNavigate('rewards');
            }}
            className={`hidden md:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap ${
              activePage === 'rewards'
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                : 'text-slate-300 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            <Gift className="w-4 h-4 text-emerald-400" />
            <span>Rewards</span>
          </button>
        </div>

        {/* Center/Right: Unified Balance (Gems + Pet RAP) + Green WALLET + Account */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <div
            title={
              user
                ? `${formatGems(user.gems)} Gems + ${formatGems(petRapTotal)} Pet RAP (${petCount} pets)`
                : 'Sign in to view your Gems + Pet RAP balance'
            }
            className={`${
              user ? 'flex' : 'hidden sm:flex'
            } items-center bg-[#0b0e16] border border-white/[0.07] rounded-xl p-0.5 sm:p-1 gap-1 shadow-inner`}
          >
            <button
              type="button"
              onClick={() => {
                playClick();
                user ? onOpenWallet() : onOpenAuth();
              }}
              className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-lg hover:bg-white/[0.04] transition-colors cursor-pointer"
            >
              <GemIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
              <span className="font-mono-num text-xs sm:text-sm font-bold text-white whitespace-nowrap">
                {user ? formatGems(user.gems + petRapTotal) : '0'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                playClick();
                user ? onOpenWallet() : onOpenAuth();
              }}
              aria-label="Wallet"
              className="btn-emerald flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-extrabold uppercase tracking-wide px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              <Wallet className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Wallet</span>
            </button>
          </div>

          {user ? (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => {
                  playClick();
                  setMenuOpen((prev) => !prev);
                  setNotifOpen(false);
                  setGamesOpen(false);
                }}
                className="flex items-center gap-2 bg-[#171d2c] hover:bg-[#1e2638] border border-white/[0.08] rounded-xl px-2 sm:px-2.5 py-1.5 transition-colors cursor-pointer"
              >
                <span className="hidden sm:inline-flex items-center justify-center min-w-[24px] h-5 px-1.5 rounded-md bg-[#242c40] text-[10px] font-bold font-mono-num text-amber-300 border border-amber-400/25">
                  {levelInfo.level}
                </span>
                <AvatarImage src={avatarSrc} username={user.username} sizeClass="w-7 h-7" />
                <span className="hidden sm:inline text-xs sm:text-sm font-semibold text-slate-100 max-w-[120px] truncate">
                  {user.username}
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                    menuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {menuOpen && (
                <div className="absolute right-0 mt-2 w-56 bg-[#161b26] border border-white/[0.08] rounded-xl shadow-2xl py-1.5 animate-modal-enter z-50">
                  {isOwner && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenOwnerPanel();
                        }}
                        className="w-full px-3.5 py-2.5 text-left text-sm text-amber-300 hover:bg-amber-500/10 flex items-center gap-3 font-semibold transition-colors cursor-pointer"
                      >
                        <Crown className="w-4 h-4 text-amber-400" />
                        <span>{staffPanelLabel}</span>
                      </button>
                      <div className="my-1 border-t border-white/[0.06]" />
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenFullProfile();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm text-slate-200 hover:bg-white/[0.05] hover:text-white flex items-center gap-3 transition-colors cursor-pointer"
                  >
                    <User className="w-4 h-4 text-slate-400" />
                    <span>Account</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenTransactions();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm text-slate-200 hover:bg-white/[0.05] hover:text-white flex items-center gap-3 transition-colors cursor-pointer"
                  >
                    <Wallet className="w-4 h-4 text-slate-400" />
                    <span>Transactions</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenProfileModal();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm text-slate-200 hover:bg-white/[0.05] hover:text-white flex items-center gap-3 transition-colors cursor-pointer"
                  >
                    <Activity className="w-4 h-4 text-slate-400" />
                    <span>Activity</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenFullProfile();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm text-slate-200 hover:bg-white/[0.05] hover:text-white flex items-center gap-3 transition-colors cursor-pointer"
                  >
                    <History className="w-4 h-4 text-slate-400" />
                    <span>Game History</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenSettings();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm text-slate-200 hover:bg-white/[0.05] hover:text-white flex items-center gap-3 transition-colors cursor-pointer"
                  >
                    <Settings className="w-4 h-4 text-slate-400" />
                    <span>Settings</span>
                  </button>
                  <div className="my-1 border-t border-white/[0.06]" />
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-sm text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 flex items-center gap-3 transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                playClick();
                onOpenAuth();
              }}
              className="btn-primary flex items-center gap-1.5 text-[11px] sm:text-xs font-bold uppercase tracking-wide px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
          )}

          {/* Audio SFX */}
          <button
            type="button"
            onClick={onToggleSfx}
            title={sfxMuted ? 'Unmute Arena Sound Effects' : 'Mute Arena Sound Effects'}
            aria-label={sfxMuted ? 'Unmute sound effects' : 'Mute sound effects'}
            className="hidden sm:flex w-9 h-9 rounded-xl bg-[#171d2c] hover:bg-[#1e2638] border border-white/[0.07] items-center justify-center text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            {sfxMuted ? (
              <VolumeX className="w-4 h-4 text-slate-500" />
            ) : (
              <Volume2 className="w-4 h-4 text-sky-400" />
            )}
          </button>

          {/* Notifications */}
          <div className="relative hidden sm:block" ref={notifRef}>
            <button
              type="button"
              onClick={() => {
                setNotifOpen((prev) => !prev);
                setMenuOpen(false);
                setGamesOpen(false);
              }}
              aria-label="Notifications"
              className="relative w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-[#171d2c] hover:bg-[#1e2638] border border-white/[0.07] flex items-center justify-center text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-rose-500 text-[10px] font-bold text-white flex items-center justify-center font-mono-num">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 bg-[#161b26] border border-white/[0.08] rounded-xl shadow-2xl overflow-hidden animate-modal-enter z-50">
                <div className="px-4 py-3 border-b border-white/[0.06] flex items-center justify-between">
                  <span className="text-sm font-semibold text-white">Notifications</span>
                  {notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={onMarkAllRead}
                      className="text-xs text-sky-400 hover:text-sky-300 font-medium cursor-pointer"
                    >
                      Mark all read
                    </button>
                  )}
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.05]">
                  {notifications.length === 0 ? (
                    <div className="px-4 py-8 text-center text-xs text-slate-400">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <div
                        key={n.id}
                        className={`px-4 py-3 transition-colors ${
                          n.read ? 'opacity-65' : 'bg-white/[0.03]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-white">{n.title}</span>
                          <span className="text-[11px] text-slate-400 shrink-0">{n.time}</span>
                        </div>
                        <p className="text-xs text-slate-400 mt-1 leading-relaxed">{n.detail}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Chat Toggle (Mobile + Desktop) */}
          <button
            type="button"
            onClick={() => {
              playClick();
              onToggleDesktopChat();
            }}
            title={chatOpen ? 'Hide Live Chat' : 'Open Live Chat'}
            aria-label="Toggle Desktop Live Chat"
            className={`hidden lg:flex w-9 h-9 rounded-xl border items-center justify-center transition-colors cursor-pointer ${
              chatOpen
                ? 'bg-blue-500/20 border-blue-500/45 text-blue-300'
                : 'bg-[#171d2c] hover:bg-[#1e2638] border-white/[0.07] text-slate-300 hover:text-white'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              playClick();
              onToggleMobileChat();
            }}
            title="Toggle Live Chat"
            aria-label="Toggle Live Chat"
            className="lg:hidden w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-[#171d2c] hover:bg-[#1e2638] border border-white/[0.07] flex items-center justify-center text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <MessageSquare className="w-4 h-4" />
          </button>
        </div>
      </div>

      {showHolidayLights ? (
        <div
          aria-hidden="true"
          className="h-2.5 w-full overflow-hidden flex items-center justify-around px-4 bg-[#0b0e16] border-t border-white/[0.05] pointer-events-none"
        >
          {Array.from({ length: 28 }).map((_, idx) => {
            const colors = ['#f43f5e', '#38bdf8', '#f59e0b', '#22c55e'];
            const c = colors[idx % colors.length];
            return (
              <span
                key={idx}
                className="w-1.5 h-1.5 rounded-full animate-bulb-twinkle"
                style={{
                  backgroundColor: c,
                  boxShadow: `0 0 8px ${c}`,
                  animationDelay: `${(idx % 6) * 0.35}s`,
                }}
              />
            );
          })}
        </div>
      ) : (
        <div aria-hidden="true" className="h-[1px] w-full arena-prism-line opacity-50 pointer-events-none" />
      )}
    </header>
  );
}
