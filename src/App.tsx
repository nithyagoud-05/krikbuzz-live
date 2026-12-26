import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Database,
  HelpCircle,
  MapPin,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Target,
  Trophy,
  User,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { buildScorecard, formatDismissal } from '../shared/cricket.ts';
import type {
  BallDoc,
  ChatMessage,
  CommentaryItem,
  CommentarySource,
  MatchSummary,
  RecapResponse,
  WsServerMessage,
} from '../shared/cricket.ts';
import heroBatsmanAction from './assets/images/hero_batsman_action_1798267494388.jpg';
import stadiumBackdrop from './assets/images/stadium_night_backdrop_1798266720544.jpg';
import { AccountDrawer } from './components/AccountDrawer.tsx';
import type { PublicUser } from './components/AccountDrawer.tsx';
import { AskPanel } from './components/AskPanel.tsx';
import { ChatPanel } from './components/ChatPanel.tsx';
import { LeaderboardPanel } from './components/LeaderboardPanel.tsx';
import { PredictPanel } from './components/PredictPanel.tsx';
import { RecapCard } from './components/RecapCard.tsx';
import { PlayerAvatar, ResilientPhoto } from './components/ResilientPhoto.tsx';
import { ScorecardView } from './components/ScorecardView.tsx';
import { apiFetch, buildWsUrl } from './lib/api.ts';

interface SystemStatus {
  db: 'not_configured' | 'connecting' | 'connected' | 'error';
  dbError: string | null;
  indexesReady: boolean;
  simLoopRunning: boolean;
  connectedClients: number;
  configured: {
    mongodb: boolean;
    gemini: boolean;
    jwtSecret: boolean;
    adminSeed: boolean;
  };
  retentionKeepRuns: number;
  simIntervalMs: number;
}

type WsState = 'connecting' | 'replaying' | 'live' | 'reconnecting' | 'disconnected';
type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated' | 'unavailable';
type TabId = 'feed' | 'scorecard' | 'predict' | 'chat' | 'ask' | 'leaderboard';

const DEFAULT_MATCH_ID = 'demo';
const CURSOR_STORAGE_KEY = `krikbuzz:cursor:${DEFAULT_MATCH_ID}`;

const TABS: {
  id: TabId;
  label: string;
  shortLabel: string;
  subtitle: string;
  icon: typeof Activity;
}[] = [
  {
    id: 'feed',
    label: 'Live Feed',
    shortLabel: 'Feed',
    subtitle: 'Ball-by-ball broadcast commentary timeline',
    icon: Activity,
  },
  {
    id: 'scorecard',
    label: 'Scorecard',
    shortLabel: 'Score',
    subtitle: 'Complete batting, bowling, and over breakdown',
    icon: BarChart3,
  },
  {
    id: 'predict',
    label: 'Predict',
    shortLabel: 'Predict',
    subtitle: 'Call the next over before the first delivery',
    icon: Target,
  },
  {
    id: 'chat',
    label: 'Chat',
    shortLabel: 'Chat',
    subtitle: 'Live moderated stadium discussion',
    icon: MessageSquare,
  },
  {
    id: 'ask',
    label: 'Ask',
    shortLabel: 'Ask',
    subtitle: 'Grounded match intelligence from stored deliveries',
    icon: HelpCircle,
  },
  {
    id: 'leaderboard',
    label: 'Leaderboard',
    shortLabel: 'Leaders',
    subtitle: 'Tournament prediction standings',
    icon: Trophy,
  },
];

function commentarySourceMeta(source: CommentarySource): { label: string; className: string } {
  if (source === 'ai_generated') {
    return { label: 'AI commentary', className: 'text-[#c6f135]' };
  }
  if (source === 'ai_cached') {
    return { label: 'AI cached', className: 'text-sky-300' };
  }
  return { label: 'Template', className: 'text-slate-400' };
}

function readSavedCursor(): { runId: string; seq: number } | null {
  try {
    const raw = window.localStorage.getItem(CURSOR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { runId?: unknown; seq?: unknown };
    if (
      typeof parsed.runId === 'string' &&
      /^[a-zA-Z0-9_-]{1,64}$/.test(parsed.runId) &&
      typeof parsed.seq === 'number' &&
      Number.isInteger(parsed.seq) &&
      parsed.seq >= 0
    ) {
      return { runId: parsed.runId, seq: parsed.seq };
    }
    return null;
  } catch {
    return null;
  }
}

function writeSavedCursor(runId: string, seq: number): void {
  try {
    window.localStorage.setItem(CURSOR_STORAGE_KEY, JSON.stringify({ runId, seq }));
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

function ballBadge(ball: BallDoc): { label: string; className: string } {
  if (ball.wicket) {
    return {
      label: 'W',
      className: 'bg-rose-500 text-white border border-rose-400',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: `${ball.extraRuns}Wd`,
      className: 'bg-amber-500/20 text-amber-200 border border-amber-400/50',
    };
  }
  if (ball.extraType === 'noball') {
    return {
      label: ball.batRuns > 0 ? `${ball.totalRuns}Nb` : 'Nb',
      className: 'bg-amber-500/20 text-amber-200 border border-amber-400/50',
    };
  }
  if (ball.extraType === 'bye') {
    return {
      label: `${ball.extraRuns}B`,
      className: 'bg-white/10 text-slate-100 border border-white/15',
    };
  }
  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.extraRuns}Lb`,
      className: 'bg-white/10 text-slate-100 border border-white/15',
    };
  }
  if (ball.batRuns === 6) {
    return {
      label: '6',
      className: 'bg-amber-400 text-[#080c13] border border-amber-300',
    };
  }
  if (ball.batRuns === 4) {
    return {
      label: '4',
      className: 'bg-[#c6f135] text-[#080c13] border border-[#d9f968]',
    };
  }
  if (ball.batRuns === 0) {
    return {
      label: '•',
      className: 'bg-white/[0.05] text-slate-400 border border-white/10',
    };
  }
  return {
    label: String(ball.batRuns),
    className: 'bg-white/[0.1] text-white border border-white/15',
  };
}

function describeBall(ball: BallDoc): string {
  if (ball.wicket) {
    return `${ball.wicket.outBatter} OUT (${formatDismissal(ball.wicket, ball.bowler)})`;
  }
  if (ball.extraType === 'wide') return `Wide (+${ball.extraRuns} extra)`;
  if (ball.extraType === 'noball') {
    return ball.batRuns > 0
      ? `No-ball, ${ball.striker} hits ${ball.batRuns} (${ball.totalRuns} total)`
      : `No-ball (+${ball.extraRuns} extra)`;
  }
  if (ball.extraType === 'bye') return `${ball.extraRuns} bye${ball.extraRuns === 1 ? '' : 's'}`;
  if (ball.extraType === 'legbye') {
    return `${ball.extraRuns} leg bye${ball.extraRuns === 1 ? '' : 's'}`;
  }
  if (ball.batRuns === 6) return `SIX by ${ball.striker}`;
  if (ball.batRuns === 4) return `FOUR by ${ball.striker}`;
  if (ball.batRuns === 0) return `Dot ball to ${ball.striker}`;
  return `${ball.batRuns} run${ball.batRuns === 1 ? '' : 's'} to ${ball.striker}`;
}

function getInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'F';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function wsStatusLabel(state: WsState): string {
  if (state === 'live') return 'Live';
  if (state === 'replaying') return 'Syncing';
  if (state === 'reconnecting') return 'Reconnecting';
  if (state === 'connecting') return 'Connecting';
  return 'Offline';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('feed');
  const [accountOpen, setAccountOpen] = useState(false);
  const [sysStatus, setSysStatus] = useState<SystemStatus | null>(null);
  const [matchMeta, setMatchMeta] = useState<MatchSummary | null>(null);
  const [matchError, setMatchError] = useState<string | null>(null);

  const [balls, setBalls] = useState<BallDoc[]>([]);
  const [commentaryByKey, setCommentaryByKey] = useState<Record<string, CommentaryItem>>({});
  const [recap, setRecap] = useState<RecapResponse | null>(null);
  const [recapLoading, setRecapLoading] = useState(false);
  const [recapError, setRecapError] = useState<string | null>(null);
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [lastScoredTick, setLastScoredTick] = useState(0);
  const [wsState, setWsState] = useState<WsState>('connecting');
  const [gapWarning, setGapWarning] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // JWT is never stored in localStorage/sessionStorage; persistence uses an HttpOnly session cookie.
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking');
  const [authRestoreError, setAuthRestoreError] = useState<string | null>(null);
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [simMsg, setSimMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [simBusy, setSimBusy] = useState(false);

  const seenSeqsRef = useRef<Set<number>>(new Set());
  const seenChatIdsRef = useRef<Set<string>>(new Set());
  const lastSeqRef = useRef<number>(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef<number>(0);
  const refetchingRef = useRef<boolean>(false);
  const chatLoadedRef = useRef<boolean>(false);
  const commentaryLoadedRunRef = useRef<string | null>(null);
  const ballRowRefs = useRef<Map<number, HTMLLIElement>>(new Map());
  const initialCursorRef = useRef<{ runId: string; seq: number } | null>(readSavedCursor());
  const autoRecapCheckedRef = useRef<boolean>(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabButtonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const contentAnchorRef = useRef<HTMLDivElement | null>(null);
  const authEpochRef = useRef<number>(0);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const restoreSession = useCallback(async () => {
    const epoch = authEpochRef.current;
    setAuthStatus('checking');
    setAuthRestoreError(null);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await apiFetch('/api/auth/me', {
        method: 'GET',
        signal: controller.signal,
      });
      if (epoch !== authEpochRef.current) return;
      if (res.status === 401) {
        setToken(null);
        setUser(null);
        setAuthStatus('unauthenticated');
        setAuthRestoreError(null);
        return;
      }
      if (!res.ok) {
        setAuthStatus('unavailable');
        setAuthRestoreError(
          res.status === 503
            ? 'Session verification is temporarily unavailable. Please retry shortly.'
            : `Could not verify your session right now (${res.status}).`,
        );
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { user?: PublicUser };
      if (!data.user) {
        setAuthStatus('unavailable');
        setAuthRestoreError('Could not verify your session right now.');
        return;
      }
      setUser(data.user);
      setAuthStatus('authenticated');
      setAuthRestoreError(null);
    } catch {
      if (epoch !== authEpochRef.current) return;
      setAuthStatus('unavailable');
      setAuthRestoreError('Unable to reach the server to verify your session.');
    } finally {
      clearTimeout(timeoutId);
    }
  }, []);

  useEffect(() => {
    void restoreSession();
  }, [restoreSession]);

  const handleUnauthorized = useCallback(
    (message = 'Your session expired. Please sign in again.') => {
      authEpochRef.current += 1;
      setToken(null);
      setUser(null);
      setAuthStatus('unauthenticated');
      setAuthRestoreError(null);
      setAuthMsg({ kind: 'err', text: message });
      setSimMsg(null);
      showToast(message);
    },
    [showToast],
  );

  const mergeBalls = useCallback((incoming: BallDoc[]) => {
    if (incoming.length === 0) return;
    const fresh: BallDoc[] = [];
    for (const ball of incoming) {
      if (seenSeqsRef.current.has(ball.seq)) {
        continue;
      }
      seenSeqsRef.current.add(ball.seq);
      fresh.push(ball);
      if (ball.seq > lastSeqRef.current) {
        lastSeqRef.current = ball.seq;
      }
    }

    if (fresh.length > 0) {
      setBalls((prev) => {
        const merged = [...prev, ...fresh];
        merged.sort((a, b) => a.seq - b.seq);
        return merged;
      });
    }
  }, []);

  const mergeChatMessages = useCallback((incoming: ChatMessage[]) => {
    if (incoming.length === 0) return;
    const fresh: ChatMessage[] = [];
    for (const msg of incoming) {
      if (seenChatIdsRef.current.has(msg.id)) continue;
      seenChatIdsRef.current.add(msg.id);
      fresh.push(msg);
    }
    if (fresh.length > 0) {
      setChatMessages((prev) => {
        const merged = [...prev, ...fresh];
        merged.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return merged.slice(-150);
      });
    }
  }, []);

  const fetchMissedBalls = useCallback(
    async (since: number) => {
      if (refetchingRef.current) return;
      refetchingRef.current = true;
      try {
        const res = await apiFetch(
          `/api/matches/${encodeURIComponent(DEFAULT_MATCH_ID)}/balls?since=${since}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { balls?: BallDoc[]; truncated?: boolean };
        if (data.truncated) {
          setGapWarning(
            'Older deliveries outside the retention window are no longer available for full replay.',
          );
        }
        if (Array.isArray(data.balls)) {
          mergeBalls(data.balls);
        }
      } finally {
        refetchingRef.current = false;
      }
    },
    [mergeBalls],
  );

  const mergeCommentary = useCallback((incoming: CommentaryItem[]) => {
    if (incoming.length === 0) return;
    setCommentaryByKey((prev) => {
      const next = { ...prev };
      for (const item of incoming) {
        next[`${item.runId}:${item.seq}`] = item;
      }
      return next;
    });
  }, []);

  const fetchCommentaryHistory = useCallback(
    async (runId?: string) => {
      try {
        const qs = new URLSearchParams({ limit: '80' });
        if (runId) qs.set('runId', runId);
        const res = await apiFetch(
          `/api/matches/${encodeURIComponent(DEFAULT_MATCH_ID)}/commentary?${qs.toString()}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { commentary?: CommentaryItem[] };
        if (Array.isArray(data.commentary)) {
          mergeCommentary(data.commentary);
        }
      } catch {
        // Non-fatal; live commentary still streams over /ws.
      }
    },
    [mergeCommentary],
  );

  const fetchRecap = useCallback(
    async (sinceSeq: number, runId: string | null, autoTriggered = false) => {
      setRecapLoading(true);
      setRecapError(null);
      try {
        const qs = new URLSearchParams({ since: String(Math.max(0, sinceSeq)) });
        if (runId) qs.set('runId', runId);
        const res = await apiFetch(
          `/api/matches/${encodeURIComponent(DEFAULT_MATCH_ID)}/recap?${qs.toString()}`,
        );
        const data = (await res.json().catch(() => ({}))) as RecapResponse & { error?: string };
        if (!res.ok) {
          if (!autoTriggered) {
            setRecapError(data.error ?? `Could not load recap (${res.status}).`);
          }
          return;
        }
        if (autoTriggered && !data.worthShowing) {
          return;
        }
        setRecap(data);
      } catch {
        if (!autoTriggered) setRecapError('Network error loading recap.');
      } finally {
        setRecapLoading(false);
      }
    },
    [],
  );

  const fetchChatHistory = useCallback(async () => {
    setChatLoading(true);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(DEFAULT_MATCH_ID)}/chat?limit=50`);
      if (!res.ok) return;
      const data = (await res.json()) as { messages?: ChatMessage[] };
      if (Array.isArray(data.messages)) {
        mergeChatMessages(data.messages);
        chatLoadedRef.current = true;
      }
    } finally {
      setChatLoading(false);
    }
  }, [mergeChatMessages]);

  const refreshStatusAndMatch = useCallback(async () => {
    try {
      const statusRes = await apiFetch('/api/system/status');
      if (statusRes.ok) {
        const statusData = (await statusRes.json()) as SystemStatus;
        setSysStatus(statusData);
        if (statusData.db !== 'connected') {
          setMatchError(null);
          return;
        }
        if (!chatLoadedRef.current) {
          void fetchChatHistory();
        }
      }
      const matchRes = await apiFetch('/api/matches');
      if (matchRes.ok) {
        const data = (await matchRes.json()) as { matches: MatchSummary[] };
        const demo = data.matches.find((m) => m.id === DEFAULT_MATCH_ID) ?? data.matches[0] ?? null;
        setMatchMeta(demo);
        setMatchError(null);
      } else {
        const body = (await matchRes.json().catch(() => ({}))) as { error?: string };
        setMatchError(body.error ?? `Failed to load matches (${matchRes.status}).`);
      }
    } catch {
      setMatchError('Cannot reach the Krikbuzz Live server.');
    }
  }, [fetchChatHistory]);

  const connectWs = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }

    const since = lastSeqRef.current;
    const url = buildWsUrl(DEFAULT_MATCH_ID, since);
    setWsState(retryCountRef.current > 0 ? 'reconnecting' : 'connecting');

    const socket = new WebSocket(url);
    wsRef.current = socket;

    socket.onmessage = (event) => {
      let msg: WsServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as WsServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'connected') {
        retryCountRef.current = 0;
        setWsState('replaying');
        return;
      }
      if (msg.type === 'gap_warning') {
        setGapWarning(msg.message);
        return;
      }
      if (msg.type === 'sync_complete') {
        setWsState('live');
        return;
      }
      if (msg.type === 'error') {
        setWsState('disconnected');
        return;
      }
      if (msg.type === 'chat') {
        mergeChatMessages([
          {
            id: msg.id,
            matchId: msg.matchId,
            userId: msg.userId,
            userName: msg.userName,
            text: msg.text,
            createdAt: msg.createdAt,
          },
        ]);
        return;
      }
      if (msg.type === 'commentary') {
        mergeCommentary([
          {
            matchId: msg.matchId,
            runId: msg.runId,
            seq: msg.seq,
            text: msg.text,
            source: msg.source,
            createdAt: msg.createdAt,
          },
        ]);
        return;
      }
      if (msg.type === 'over_scored') {
        setLastScoredTick((t) => t + 1);
        showToast(
          `Over ${msg.over} (Inn ${msg.innings}) scored: ${msg.runs} runs (${msg.bucket})`,
        );
        return;
      }
      if (msg.type === 'ball') {
        const prevLast = lastSeqRef.current;
        if (prevLast > 0 && msg.seq > prevLast + 1) {
          void fetchMissedBalls(prevLast);
        }
        mergeBalls([
          {
            matchId: msg.matchId,
            runId: msg.runId,
            seq: msg.seq,
            innings: msg.innings,
            over: msg.over,
            ball: msg.ball,
            legal: msg.legal,
            striker: msg.striker,
            nonStriker: msg.nonStriker,
            bowler: msg.bowler,
            batRuns: msg.batRuns,
            extraType: msg.extraType,
            extraRuns: msg.extraRuns,
            totalRuns: msg.totalRuns,
            wicket: msg.wicket,
            createdAt: msg.createdAt,
          },
        ]);
      }
    };

    socket.onclose = () => {
      if (wsRef.current !== socket) return;
      wsRef.current = null;
      setWsState('reconnecting');
      const delay = Math.min(15_000, 1000 * 2 ** retryCountRef.current);
      retryCountRef.current += 1;
      reconnectTimerRef.current = setTimeout(connectWs, delay);
    };

    socket.onerror = () => {
      socket.close();
    };
  }, [fetchMissedBalls, mergeBalls, mergeChatMessages, mergeCommentary, showToast]);

  useEffect(() => {
    void refreshStatusAndMatch();
    connectWs();

    const poll = setInterval(() => {
      void refreshStatusAndMatch();
    }, 5000);

    return () => {
      clearInterval(poll);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [connectWs, refreshStatusAndMatch]);

  const activeRunId = useMemo(() => {
    if (balls.length > 0) return balls[balls.length - 1].runId;
    return matchMeta?.currentRunId ?? null;
  }, [balls, matchMeta]);

  const activeRunBalls = useMemo(() => {
    if (!activeRunId) return [];
    return balls.filter((b) => b.runId === activeRunId);
  }, [balls, activeRunId]);

  const replayedScorecard = useMemo(() => {
    const teams: [string, string] = matchMeta?.teams ?? ['Mumbai Mariners', 'Bengaluru Blasters'];
    return buildScorecard(
      activeRunBalls,
      teams,
      matchMeta?.maxOvers ?? 5,
      matchMeta?.wicketsLimit ?? 10,
    );
  }, [activeRunBalls, matchMeta]);

  const recentStrip = useMemo(() => activeRunBalls.slice(-8), [activeRunBalls]);
  const recentFeed = useMemo(() => [...balls].reverse().slice(0, 40), [balls]);
  const displayFeed = useMemo(() => {
    if (highlightedSeq === null) return recentFeed;
    if (recentFeed.some((b) => b.seq === highlightedSeq)) return recentFeed;
    const target = balls.find((b) => b.seq === highlightedSeq);
    return target ? [target, ...recentFeed] : recentFeed;
  }, [balls, highlightedSeq, recentFeed]);

  // Real derived broadcast context for the Match Info strip & Live Feed rail.
  const currentInn = replayedScorecard.innings[replayedScorecard.currentInnings - 1];
  const otherInn = replayedScorecard.innings[replayedScorecard.currentInnings === 1 ? 1 : 0];
  const latestOverSummary =
    currentInn.overSummaries.length > 0
      ? currentInn.overSummaries[currentInn.overSummaries.length - 1]
      : null;

  const topBatter = useMemo(() => {
    if (currentInn.batters.length === 0) return null;
    return [...currentInn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  }, [currentInn.batters]);

  const topBowler = useMemo(() => {
    if (currentInn.bowlers.length === 0) return null;
    return [...currentInn.bowlers].sort(
      (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded,
    )[0];
  }, [currentInn.bowlers]);

  const boundaryCount = useMemo(() => {
    let fours = 0;
    let sixes = 0;
    for (const b of currentInn.batters) {
      fours += b.fours;
      sixes += b.sixes;
    }
    return { fours, sixes };
  }, [currentInn.batters]);

  const strikerStats = useMemo(
    () => currentInn.batters.find((b) => b.name === currentInn.currentStriker) ?? null,
    [currentInn.batters, currentInn.currentStriker],
  );
  const nonStrikerStats = useMemo(
    () => currentInn.batters.find((b) => b.name === currentInn.currentNonStriker) ?? null,
    [currentInn.batters, currentInn.currentNonStriker],
  );
  const bowlerStats = useMemo(
    () => currentInn.bowlers.find((b) => b.name === currentInn.currentBowler) ?? null,
    [currentInn.bowlers, currentInn.currentBowler],
  );

  // Load persisted commentary for the active run once available.
  useEffect(() => {
    if (sysStatus?.db !== 'connected' || !activeRunId) return;
    if (commentaryLoadedRunRef.current === activeRunId) return;
    commentaryLoadedRunRef.current = activeRunId;
    void fetchCommentaryHistory(activeRunId);
  }, [activeRunId, fetchCommentaryHistory, sysStatus?.db]);

  // On return with a saved non-sensitive match cursor, auto-offer Catch Me Up if >= 6 balls missed or run rolled over.
  useEffect(() => {
    if (autoRecapCheckedRef.current) return;
    if (sysStatus?.db !== 'connected' || !matchMeta) return;
    autoRecapCheckedRef.current = true;
    const saved = initialCursorRef.current;
    if (!saved) return;
    const runChanged = saved.runId !== matchMeta.currentRunId;
    const missed = matchMeta.lastSeq - saved.seq;
    if (runChanged || missed >= 6) {
      void fetchRecap(saved.seq, saved.runId, true);
    }
  }, [fetchRecap, matchMeta, sysStatus?.db]);

  // Keep non-sensitive match cursor ({ runId, seq }) updated for next return visit.
  useEffect(() => {
    if (!activeRunId || balls.length === 0) return;
    const latest = balls[balls.length - 1];
    writeSavedCursor(activeRunId, latest.seq);
  }, [activeRunId, balls]);

  const selectTab = useCallback((tab: TabId, shouldScroll = false) => {
    setActiveTab(tab);
    if (shouldScroll) {
      setTimeout(() => {
        contentAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }
  }, []);

  const handleJumpToSeq = useCallback(
    (seq: number) => {
      setActiveTab('feed');
      setHighlightedSeq(seq);
      if (!seenSeqsRef.current.has(seq) && seq > 0) {
        void fetchMissedBalls(Math.max(0, seq - 1));
      }
      setTimeout(() => {
        const el = ballRowRefs.current.get(seq);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
      setTimeout(() => {
        setHighlightedSeq((prev) => (prev === seq ? null : prev));
      }, 4000);
    },
    [fetchMissedBalls],
  );

  const handleOpenCatchMeUp = useCallback(() => {
    const saved = initialCursorRef.current;
    const since =
      saved && saved.runId === activeRunId
        ? Math.max(0, Math.min(saved.seq, Math.max(0, lastSeqRef.current - 6)))
        : Math.max(0, lastSeqRef.current - 12);
    void fetchRecap(since, saved?.runId ?? activeRunId, false);
  }, [activeRunId, fetchRecap]);

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setActiveTab(TABS[nextIdx].id);
      tabButtonRefs.current[nextIdx]?.focus();
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const payload = authMode === 'signup' ? { email, password, name } : { email, password };
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        user?: PublicUser;
        error?: string;
      };
      if (!res.ok || !data.token || !data.user) {
        setAuthMsg({ kind: 'err', text: data.error ?? `Request failed (${res.status}).` });
        return;
      }
      authEpochRef.current += 1;
      setToken(data.token);
      setUser(data.user);
      setAuthStatus('authenticated');
      setAuthRestoreError(null);
      setPassword('');
      setAuthMsg({ kind: 'ok', text: `Signed in as ${data.user.name}.` });
    } catch {
      setAuthMsg({ kind: 'err', text: 'Network error while authenticating.' });
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = useCallback(async () => {
    authEpochRef.current += 1;
    setSignOutBusy(true);
    const currentToken = token;
    try {
      const res = await apiFetch('/api/auth/logout', {
        method: 'POST',
        headers: currentToken ? { Authorization: `Bearer ${currentToken}` } : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as { revoked?: boolean };
      if (!res.ok || data.revoked === false) {
        showToast('Signed out here, but server session revocation could not be confirmed.');
      }
    } catch {
      showToast('Signed out here. Reconnect to ensure your session ends on the server.');
    } finally {
      setToken(null);
      setUser(null);
      setAuthStatus('unauthenticated');
      setAuthRestoreError(null);
      setAuthMsg(null);
      setSimMsg(null);
      setSignOutBusy(false);
    }
  }, [showToast, token]);

  const handleSimulateAction = async (action: 'step' | 'start' | 'pause' | 'next_run') => {
    setSimBusy(true);
    setSimMsg(null);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(DEFAULT_MATCH_ID)}/simulate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; match?: MatchSummary };
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) {
        setSimMsg({ kind: 'err', text: `HTTP ${res.status}: ${data.error ?? 'Denied'}` });
        return;
      }
      if (data.match) setMatchMeta(data.match);
      setSimMsg({ kind: 'ok', text: `Action "${action}" completed.` });
    } catch {
      setSimMsg({ kind: 'err', text: 'Failed to call simulate route.' });
    } finally {
      setSimBusy(false);
    }
  };

  const handleForceReconnect = () => {
    retryCountRef.current = 0;
    connectWs();
  };

  const dbReady = sysStatus?.db === 'connected';
  const dbNeedsConfig = sysStatus?.db === 'not_configured';
  const dbErrored = sysStatus?.db === 'error';

  const maxLegalBalls = Math.max(1, replayedScorecard.maxOvers * 6);
  const progressPct =
    replayedScorecard.target !== null && replayedScorecard.target > 0
      ? Math.min(100, Math.round((currentInn.runs / replayedScorecard.target) * 100))
      : Math.min(100, Math.round((currentInn.legalBalls / maxLegalBalls) * 100));

  const matchStatusText =
    replayedScorecard.status === 'completed'
      ? 'Final'
      : replayedScorecard.status === 'innings_break'
        ? 'Innings Break'
        : 'Live';

  const activeTabMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0];
  const scoreAnimKey = `${activeRunId ?? 'none'}:${currentInn.runs}:${currentInn.wickets}:${currentInn.legalBalls}`;

  return (
    <div className="min-h-screen bg-[#080c13] text-[#f4f7fb]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-[#c6f135] focus:px-3 focus:py-2 focus:text-xs focus:font-bold focus:text-[#080c13]"
      >
        Skip to live match
      </a>

      {/* ZONE 1: Slim 3-Zone Broadcast Navigation Header */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#080c13]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-3 sm:px-6 lg:px-10">
          {/* Left: Brand Identity */}
          <a
            href="#main-content"
            className="flex shrink-0 items-center gap-2 whitespace-nowrap sm:gap-2.5"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="shrink-0 sm:h-6 sm:w-6"
            >
              <rect width="24" height="24" rx="6" fill="#c6f135" />
              <path
                d="M13.5 4.5L6.5 13H11.5L10.5 19.5L17.5 11H12.5L13.5 4.5Z"
                fill="#080c13"
              />
            </svg>
            <span className="font-display text-xl font-extrabold tracking-tight text-white sm:text-2xl">
              Krikbuzz <span className="text-[#c6f135]">Live</span>
            </span>
          </a>

          {/* Center: Main Section Navigation (desktop/tablet) */}
          <nav
            role="tablist"
            aria-label="Broadcast sections"
            className="hidden h-full items-center gap-1 md:flex lg:gap-2"
          >
            {TABS.map((tab, idx) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`tab-${tab.id}`}
                  ref={(node) => {
                    tabButtonRefs.current[idx] = node;
                  }}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  aria-controls={`panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  onClick={() => selectTab(tab.id, false)}
                  className={`relative inline-flex h-full shrink-0 items-center whitespace-nowrap px-3 text-sm font-medium transition lg:px-4 ${
                    selected ? 'text-white' : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <span>{tab.label}</span>
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-[#c6f135]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right: Unobtrusive Connection + Compact Account Control */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={handleForceReconnect}
              aria-label={`Live connection: ${wsStatusLabel(wsState)}. Click to reconnect.`}
              title={`${wsStatusLabel(wsState)} — click to reconnect`}
              className={`inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition hover:bg-white/[0.06] ${
                wsState === 'live'
                  ? 'text-emerald-300'
                  : wsState === 'disconnected'
                    ? 'text-rose-300'
                    : 'text-amber-300'
              }`}
            >
              {wsState === 'live' ? (
                <>
                  <span
                    className="h-2 w-2 rounded-full bg-emerald-400 animate-live-beacon"
                    aria-hidden="true"
                  />
                  <Wifi className="hidden h-3.5 w-3.5 lg:inline" aria-hidden="true" />
                </>
              ) : (
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="text-[11px] sm:text-xs">{wsStatusLabel(wsState)}</span>
              {wsState !== 'live' && (
                <RefreshCw className="hidden h-3 w-3 opacity-80 sm:inline" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              aria-label={
                user
                  ? `Open account for ${user.name}`
                  : authStatus === 'checking'
                    ? 'Checking session'
                    : authStatus === 'unavailable'
                      ? 'Session check unavailable. Open account options.'
                      : 'Sign in or create account'
              }
              className={`inline-flex min-h-[36px] min-w-[36px] items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-2 text-xs font-semibold transition sm:px-3 ${
                user
                  ? 'border-[#c6f135]/35 bg-[#c6f135]/12 text-[#e6fc8f] hover:bg-[#c6f135]/20'
                  : authStatus === 'unavailable'
                    ? 'border-amber-400/35 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20'
                    : 'border-white/15 bg-white/[0.05] text-white hover:border-[#c6f135]/50 hover:bg-white/[0.09]'
              }`}
            >
              {user ? (
                <>
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#c6f135] font-display text-[10px] font-bold text-[#080c13]">
                    {getInitials(user.name)}
                  </span>
                  <span className="hidden max-w-[96px] truncate sm:inline">
                    {user.name.split(' ')[0]}
                  </span>
                </>
              ) : authStatus === 'checking' ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-slate-300" aria-hidden="true" />
                  <span className="hidden text-slate-300 sm:inline">Account</span>
                </>
              ) : authStatus === 'unavailable' ? (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Retry</span>
                </>
              ) : (
                <>
                  <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Sign in</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="pb-24 md:pb-14">
        {/* Discreet setup alert only if database is unconfigured or failing */}
        {(dbNeedsConfig || dbErrored) && (
          <div className="border-b border-amber-500/30 bg-amber-500/10">
            <div className="mx-auto flex max-w-[1440px] items-start gap-3 px-4 py-3 text-xs sm:px-6 lg:px-10">
              <Database className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
              <p className="text-amber-100">
                <strong className="font-semibold">
                  {dbNeedsConfig
                    ? 'Database setup required:'
                    : 'Unable to reach match database:'}
                </strong>{' '}
                {dbNeedsConfig
                  ? 'Set MONGODB_URI, JWT_SECRET, ADMIN_EMAIL, and ADMIN_PASSWORD on the server to stream live deliveries.'
                  : sysStatus?.dbError}
              </p>
            </div>
          </div>
        )}

        {/* Discreet retry banner if session restoration fails due to server/network outage */}
        {authStatus === 'unavailable' && (
          <div className="border-b border-amber-500/30 bg-amber-500/10">
            <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs sm:px-6 lg:px-10">
              <div className="flex items-start gap-2.5 text-amber-100">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                <span>{authRestoreError ?? 'Unable to verify your session right now.'}</span>
              </div>
              <button
                type="button"
                onClick={() => void restoreSession()}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/15 px-3 font-semibold text-amber-100 transition hover:bg-amber-400/25"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Retry
              </button>
            </div>
          </div>
        )}

        {/* ZONE 2: Full-Width Cinematic Match Stage */}
        <section
          aria-label="Live match broadcast stage"
          className="relative w-full overflow-hidden border-b border-white/[0.08] bg-[#080c13]"
        >
          {/* Full-bleed cricket batsman action photograph — genuinely visible */}
          <ResilientPhoto
            src={heroBatsmanAction}
            fallbackSrc={stadiumBackdrop}
            alt="Cricket batsman following through on a lofted drive beneath night stadium floodlights"
            loading="eager"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[76%_24%] opacity-[0.82] select-none sm:object-[80%_26%] lg:opacity-[0.94]"
          />

          {/* Layered directional scrims: deep obsidian on left for score legibility, open drama on right */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#080c13]/96 via-[#080c13]/72 to-[#080c13]/22"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#080c13] via-transparent to-[#080c13]/65"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#c6f135]/40 to-transparent"
          />

          <div className="relative mx-auto flex min-h-[410px] max-w-[1440px] flex-col justify-between px-4 pb-6 pt-5 sm:min-h-[465px] sm:px-6 sm:pb-8 sm:pt-7 lg:min-h-[520px] lg:px-10">
            {/* Stage Top Line: Fixture Identity + LIVE Broadcast Marker */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs sm:text-sm">
                <span className="truncate font-semibold tracking-wide text-white">
                  {matchMeta?.title ?? 'Mumbai Mariners vs Bengaluru Blasters'}
                </span>
                <span aria-hidden="true" className="text-slate-500">·</span>
                <span className="text-slate-300">
                  Innings {replayedScorecard.currentInnings} of 2
                </span>
              </div>

              <div
                className={`inline-flex items-center gap-2 font-display text-sm font-bold tracking-[0.14em] uppercase sm:text-base ${
                  replayedScorecard.status === 'live'
                    ? 'text-rose-400'
                    : replayedScorecard.status === 'innings_break'
                      ? 'text-amber-300'
                      : 'text-[#c6f135]'
                }`}
              >
                {replayedScorecard.status === 'live' && (
                  <span
                    className="h-2.5 w-2.5 rounded-full bg-rose-500 animate-live-beacon"
                    aria-hidden="true"
                  />
                )}
                <span>{matchStatusText}</span>
              </div>
            </div>

            {/* Stage Center Focal Point: Massive Asymmetric Scoreboard Typography */}
            <div className="my-8 max-w-2xl sm:my-10">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <p className="text-lg font-bold tracking-wide text-white sm:text-2xl">
                  {currentInn.battingTeam}
                </p>
                <span className="text-xs font-medium text-slate-300 sm:text-sm">
                  vs {currentInn.bowlingTeam}
                </span>
              </div>

              <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
                <h1
                  key={scoreAnimKey}
                  className="animate-score-tick font-display text-[5rem] font-extrabold leading-[0.88] tracking-tight text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.65)] sm:text-[6.75rem] lg:text-[8.25rem]"
                >
                  {currentInn.runs}
                  <span className="mx-0.5 font-bold text-white/40">/</span>
                  <span className="text-slate-100">{currentInn.wickets}</span>
                </h1>

                <div className="pb-1 font-mono text-lg font-medium text-slate-200 sm:text-2xl">
                  <span>{currentInn.overs}</span>
                  <span className="text-slate-400"> / {replayedScorecard.maxOvers}.0 ov</span>
                </div>
              </div>

              {/* Rate & Chase Context — unboxed editorial baseline */}
              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm text-slate-200 sm:text-base">
                <span>
                  <span className="text-slate-400">CRR </span>
                  <strong className="font-mono font-semibold text-[#c6f135] tabular-nums">
                    {currentInn.runRate.toFixed(2)}
                  </strong>
                </span>
                {replayedScorecard.target !== null && (
                  <>
                    <span aria-hidden="true" className="text-white/25">·</span>
                    <span>
                      <span className="text-slate-400">Target </span>
                      <strong className="font-mono font-semibold text-white tabular-nums">
                        {replayedScorecard.target}
                      </strong>
                    </span>
                  </>
                )}
                {replayedScorecard.requiredRunRate !== null &&
                  replayedScorecard.status !== 'completed' && (
                    <>
                      <span aria-hidden="true" className="text-white/25">·</span>
                      <span>
                        <span className="text-slate-400">RRR </span>
                        <strong className="font-mono font-semibold text-amber-300 tabular-nums">
                          {replayedScorecard.requiredRunRate.toFixed(2)}
                        </strong>
                      </span>
                    </>
                  )}
                {replayedScorecard.runsNeeded !== null &&
                  replayedScorecard.ballsRemaining !== null &&
                  replayedScorecard.status !== 'completed' && (
                    <>
                      <span aria-hidden="true" className="text-white/25">·</span>
                      <span className="tabular-nums text-white">
                        Need <strong>{replayedScorecard.runsNeeded}</strong> off{' '}
                        <strong>{replayedScorecard.ballsRemaining}</strong>
                      </span>
                    </>
                  )}
                {replayedScorecard.currentInnings === 2 && otherInn.legalBalls > 0 && (
                  <>
                    <span aria-hidden="true" className="hidden text-white/25 sm:inline">·</span>
                    <span className="hidden text-sm text-slate-300 sm:inline tabular-nums">
                      {otherInn.battingTeam}: {otherInn.runs}/{otherInn.wickets} ({otherInn.overs})
                    </span>
                  </>
                )}
              </div>

              {replayedScorecard.result && (
                <p className="mt-3 font-display text-xl font-bold tracking-wide text-[#c6f135] sm:text-2xl">
                  {replayedScorecard.result}
                </p>
              )}
            </div>

            {/* Stage Bottom Anchored Broadcast Bar: Crease Trio + Delivery Ticker */}
            <div className="flex flex-col gap-5 border-t border-white/15 pt-4 lg:flex-row lg:items-end lg:justify-between">
              {/* Active Crease Players — clean unboxed broadcast layout */}
              {currentInn.currentStriker ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-6">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <PlayerAvatar name={currentInn.currentStriker} accent="lime" size="md" />
                    <div className="min-w-0">
                      <span className="block text-[11px] text-slate-400">Striker</span>
                      <div className="flex items-baseline gap-2 truncate">
                        <span className="truncate text-sm font-semibold text-white">
                          {currentInn.currentStriker}
                          <span className="ml-0.5 text-[#c6f135]">*</span>
                        </span>
                        {strikerStats && (
                          <span className="shrink-0 font-mono text-xs text-slate-300 tabular-nums">
                            {strikerStats.runs}({strikerStats.balls})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex min-w-0 items-center gap-2.5">
                    <PlayerAvatar name={currentInn.currentNonStriker ?? 'N'} size="md" />
                    <div className="min-w-0">
                      <span className="block text-[11px] text-slate-400">Non-striker</span>
                      <div className="flex items-baseline gap-2 truncate">
                        <span className="truncate text-sm font-medium text-slate-200">
                          {currentInn.currentNonStriker}
                        </span>
                        {nonStrikerStats && (
                          <span className="shrink-0 font-mono text-xs text-slate-400 tabular-nums">
                            {nonStrikerStats.runs}({nonStrikerStats.balls})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex min-w-0 items-center gap-2.5">
                    <PlayerAvatar name={currentInn.currentBowler ?? 'B'} accent="amber" size="md" />
                    <div className="min-w-0">
                      <span className="block text-[11px] text-slate-400">Bowler</span>
                      <div className="flex items-baseline gap-2 truncate">
                        <span className="truncate text-sm font-medium text-slate-200">
                          {currentInn.currentBowler}
                        </span>
                        {bowlerStats && (
                          <span className="shrink-0 font-mono text-xs text-amber-300 tabular-nums">
                            {bowlerStats.wickets}/{bowlerStats.runsConceded}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-slate-300">Waiting for opening players at the crease.</p>
              )}

              {/* Recent-Ball Broadcast Delivery Ticker + Catch Me Up CTA */}
              <div className="flex flex-wrap items-center gap-3 lg:justify-end">
                <div
                  aria-label="Recent deliveries"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {recentStrip.length === 0 ? (
                    <span className="text-xs text-slate-400">Awaiting first delivery</span>
                  ) : (
                    recentStrip.map((b, idx) => {
                      const badge = ballBadge(b);
                      const isLatest = idx === recentStrip.length - 1;
                      return (
                        <button
                          key={b.seq}
                          type="button"
                          onClick={() => handleJumpToSeq(b.seq)}
                          title={`Jump to ball #${b.seq}`}
                          className={`flex h-9 min-w-[36px] items-center justify-center rounded-md px-1.5 font-mono text-xs font-bold tabular-nums transition hover:-translate-y-0.5 ${badge.className} ${
                            isLatest ? 'ring-2 ring-white/70 ring-offset-1 ring-offset-[#080c13]' : ''
                          }`}
                        >
                          {badge.label}
                        </button>
                      );
                    })
                  )}
                </div>

                {dbReady && (
                  <button
                    type="button"
                    onClick={handleOpenCatchMeUp}
                    disabled={recapLoading}
                    className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#c6f135] px-3.5 text-xs font-bold text-[#080c13] transition hover:bg-[#d6f85c] active:scale-[0.98] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {recapLoading ? 'Summarizing...' : 'Catch Me Up'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Razor-thin full-width innings / chase progress bar */}
          <div className="relative h-1 w-full bg-white/[0.08]">
            <div
              className="h-full origin-left bg-[#c6f135] transition-transform duration-300"
              style={{ transform: `scaleX(${Math.max(0.01, progressPct / 100)})` }}
            />
          </div>
        </section>

        {/* ZONE 3: Compact Fan-Facing Match Information Strip (NO developer diagnostics) */}
        <div className="border-b border-white/[0.07] bg-[#0b111b]">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 text-xs text-slate-300 sm:px-6 lg:px-10">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
              {matchMeta?.venue && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-[#c6f135]" aria-hidden="true" />
                  <span className="font-medium text-white">{matchMeta.venue}</span>
                </span>
              )}
              <span className="tabular-nums">
                <span className="text-slate-500">Status </span>
                <span className="font-medium text-slate-200">
                  {matchStatusText} · Innings {replayedScorecard.currentInnings}/2
                </span>
              </span>
              {latestOverSummary && (
                <span className="tabular-nums">
                  <span className="text-slate-500">Over {latestOverSummary.over} </span>
                  <span className="font-mono font-medium text-white">
                    {latestOverSummary.runs} runs, {latestOverSummary.wickets}w
                  </span>
                </span>
              )}
              <span className="tabular-nums">
                <span className="text-slate-500">Extras </span>
                <span className="font-mono font-medium text-slate-200">
                  {currentInn.extras.total}
                </span>
              </span>
            </div>

            <div className="flex items-center gap-4 tabular-nums">
              <span>
                <span className="text-slate-500">4s </span>
                <span className="font-mono font-semibold text-[#c6f135]">{boundaryCount.fours}</span>
              </span>
              <span>
                <span className="text-slate-500">6s </span>
                <span className="font-mono font-semibold text-amber-300">{boundaryCount.sixes}</span>
              </span>
              <span>
                <span className="text-slate-500">Progress </span>
                <span className="font-mono font-semibold text-white">{progressPct}%</span>
              </span>
            </div>
          </div>
        </div>

        {/* Notices: Gap warning + Over-scored broadcast toast */}
        {(gapWarning || toast) && (
          <div className="mx-auto max-w-[1440px] space-y-2.5 px-4 pt-5 sm:px-6 lg:px-10">
            {gapWarning && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                <span>{gapWarning}</span>
              </div>
            )}
            {toast && (
              <div
                role="status"
                className="animate-ball-arrive flex items-center justify-between gap-3 rounded-xl border border-[#c6f135]/35 bg-[#c6f135]/10 px-4 py-3 text-xs font-medium text-[#e9fd96]"
              >
                <span>{toast}</span>
              </div>
            )}
          </div>
        )}

        {/* Catch Me Up Celebration Recap (full width editorial band when active) */}
        {(recap || recapLoading || recapError) && (
          <div className="mx-auto max-w-[1440px] px-4 pt-6 sm:px-6 lg:px-10">
            <RecapCard
              recap={recap}
              loading={recapLoading}
              error={recapError}
              onDismiss={() => {
                setRecap(null);
                setRecapError(null);
              }}
              onJumpToSeq={handleJumpToSeq}
            />
          </div>
        )}

        {/* ZONE 4: Broadcast Section Masthead & Active Experience */}
        <div
          ref={contentAnchorRef}
          className="mx-auto max-w-[1440px] scroll-mt-16 px-4 pt-8 sm:px-6 lg:px-10"
        >
          {/* Editorial Section Masthead */}
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3 border-b border-white/[0.08] pb-4">
            <div>
              <h2 className="font-display text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
                {activeTabMeta.label}
              </h2>
              <p className="mt-0.5 text-sm text-slate-400">{activeTabMeta.subtitle}</p>
            </div>
            {activeTab === 'feed' && (
              <span className="font-mono text-xs tabular-nums text-slate-400">
                {displayFeed.length} deliveries shown
              </span>
            )}
          </div>

          {/* Active Section Panel */}
          <div id={`panel-${activeTab}`} role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
            {activeTab === 'feed' && (
              <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
                {/* Editorial Broadcast Commentary Timeline (NO card wrapper) */}
                <section aria-label="Ball-by-ball commentary">
                  {matchError && (
                    <div
                      role="alert"
                      className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
                    >
                      {matchError}
                    </div>
                  )}

                  {displayFeed.length === 0 ? (
                    <div className="py-16 text-center">
                      {dbReady ? (
                        <div className="mx-auto max-w-sm space-y-3">
                          <Activity className="mx-auto h-7 w-7 text-[#c6f135]" aria-hidden="true" />
                          <p className="text-base font-semibold text-white">
                            Waiting for the next delivery
                          </p>
                          <p className="text-sm text-slate-400">
                            Commentary appears here live as each ball is bowled.
                          </p>
                          <div className="space-y-2 pt-3">
                            <div className="mx-auto h-3 w-3/4 rounded bg-white/[0.06] animate-skeleton" />
                            <div className="mx-auto h-3 w-1/2 rounded bg-white/[0.04] animate-skeleton" />
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm text-slate-400">
                          Live commentary will begin once the match feed connects.
                        </p>
                      )}
                    </div>
                  ) : (
                    <ol className="divide-y divide-white/[0.07]">
                      {displayFeed.map((ball, idx) => {
                        const badge = ballBadge(ball);
                        const commentary = commentaryByKey[`${ball.runId}:${ball.seq}`];
                        const commMeta = commentary
                          ? commentarySourceMeta(commentary.source)
                          : null;
                        const isHighlighted = highlightedSeq === ball.seq;
                        const isBigMoment =
                          Boolean(ball.wicket) || ball.batRuns === 6 || ball.batRuns === 4;

                        return (
                          <li
                            key={`${ball.matchId}:${ball.runId}:${ball.seq}`}
                            ref={(node) => {
                              if (node) ballRowRefs.current.set(ball.seq, node);
                              else ballRowRefs.current.delete(ball.seq);
                            }}
                            className={`flex items-start gap-4 px-3 py-5 transition sm:gap-5 sm:px-4 ${
                              idx === 0 ? 'animate-ball-arrive' : ''
                            } ${
                              isHighlighted
                                ? 'bg-[#c6f135]/12 ring-1 ring-inset ring-[#c6f135]/50'
                                : ball.wicket
                                  ? 'bg-gradient-to-r from-rose-500/[0.11] via-rose-500/[0.03] to-transparent'
                                  : ball.batRuns === 6
                                    ? 'bg-gradient-to-r from-amber-400/[0.1] via-amber-400/[0.025] to-transparent'
                                    : ball.batRuns === 4
                                      ? 'bg-gradient-to-r from-[#c6f135]/[0.085] via-[#c6f135]/[0.02] to-transparent'
                                      : 'hover:bg-white/[0.02]'
                            }`}
                          >
                            {/* Over stamp + delivery marker */}
                            <div className="flex w-14 shrink-0 flex-col items-center gap-1.5 tabular-nums sm:w-16">
                              <span
                                className={`flex h-11 w-11 items-center justify-center rounded-lg font-display text-xl font-extrabold leading-none ${badge.className}`}
                              >
                                {badge.label}
                              </span>
                              <span className="font-mono text-[11px] font-medium text-slate-400">
                                {ball.over}.{ball.ball}
                              </span>
                            </div>

                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <p
                                  className={`min-w-0 leading-snug ${
                                    isBigMoment
                                      ? 'font-display text-2xl font-bold tracking-wide text-white'
                                      : 'text-sm font-semibold text-white sm:text-base'
                                  }`}
                                >
                                  {describeBall(ball)}
                                </p>
                                <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                                  #{ball.seq}
                                </span>
                              </div>

                              <p className="text-xs text-slate-400">
                                <span>Innings {ball.innings}</span>
                                {!ball.legal && (
                                  <span className="text-amber-300"> · extra delivery</span>
                                )}
                                <span aria-hidden="true"> · </span>
                                <span>
                                  {ball.bowler} to {ball.striker}
                                </span>
                              </p>

                              {commentary && commMeta && (
                                <p className="max-w-[68ch] pt-1 text-sm leading-relaxed text-slate-200">
                                  {commentary.text}{' '}
                                  <span className={`ml-1.5 text-xs font-medium ${commMeta.className}`}>
                                    — {commMeta.label}
                                  </span>
                                </p>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </section>

                {/* Editorial Match Pulse Rail (100% real cricket data, ZERO auth/diagnostics) */}
                <aside className="space-y-8 border-t border-white/[0.08] pt-8 lg:sticky lg:top-20 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
                  <div>
                    <h3 className="font-display text-xl font-bold tracking-wide text-white">
                      Innings Snapshot
                    </h3>
                    <dl className="mt-3 divide-y divide-white/[0.06] text-sm tabular-nums">
                      <div className="flex items-center justify-between py-2.5">
                        <dt className="text-slate-400">Top Batter</dt>
                        <dd className="text-right font-semibold text-white">
                          {topBatter ? (
                            <>
                              {topBatter.name}{' '}
                              <span className="font-mono text-xs text-[#c6f135]">
                                {topBatter.runs}({topBatter.balls})
                              </span>
                            </>
                          ) : (
                            '—'
                          )}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between py-2.5">
                        <dt className="text-slate-400">Leading Bowler</dt>
                        <dd className="text-right font-semibold text-white">
                          {topBowler ? (
                            <>
                              {topBowler.name}{' '}
                              <span className="font-mono text-xs text-amber-300">
                                {topBowler.wickets}/{topBowler.runsConceded}
                              </span>
                            </>
                          ) : (
                            '—'
                          )}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between py-2.5">
                        <dt className="text-slate-400">Boundaries</dt>
                        <dd className="font-mono text-xs text-slate-200">
                          {boundaryCount.fours} fours · {boundaryCount.sixes} sixes
                        </dd>
                      </div>
                      <div className="flex items-center justify-between py-2.5">
                        <dt className="text-slate-400">Extras</dt>
                        <dd className="font-mono text-xs text-slate-200">
                          {currentInn.extras.total} total
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {currentInn.overSummaries.length > 0 && (
                    <div>
                      <h3 className="font-display text-xl font-bold tracking-wide text-white">
                        Over Momentum
                      </h3>
                      <div className="mt-3 space-y-2.5">
                        {currentInn.overSummaries.slice(-5).map((ov) => {
                          const barPct = Math.min(100, Math.round((ov.runs / 18) * 100));
                          return (
                            <div key={ov.over} className="space-y-1 tabular-nums">
                              <div className="flex items-center justify-between text-xs">
                                <span className="text-slate-400">
                                  Over {ov.over}
                                  {ov.complete ? '' : ` (${ov.legalBalls}/6)`}
                                </span>
                                <span className="font-mono font-semibold text-white">
                                  {ov.runs} runs{ov.wickets > 0 ? ` · ${ov.wickets}w` : ''}
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                                <div
                                  className={`h-full origin-left rounded-full transition-transform duration-300 ${
                                    ov.runs >= 11
                                      ? 'bg-amber-400'
                                      : ov.runs >= 6
                                        ? 'bg-[#c6f135]'
                                        : 'bg-slate-400'
                                  }`}
                                  style={{ transform: `scaleX(${Math.max(0.04, barPct / 100)})` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => selectTab('predict', true)}
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#c6f135] px-4 text-sm font-bold text-[#080c13] transition hover:bg-[#d6f85c] active:scale-[0.99]"
                    >
                      <Target className="h-4 w-4" aria-hidden="true" />
                      Predict Next Over
                    </button>
                    <button
                      type="button"
                      onClick={() => selectTab('chat', true)}
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.03] px-4 text-sm font-semibold text-white transition hover:border-white/25 hover:bg-white/[0.07]"
                    >
                      <MessageSquare className="h-4 w-4 text-[#c6f135]" aria-hidden="true" />
                      Join Fan Zone
                    </button>
                  </div>
                </aside>
              </div>
            )}

            {activeTab === 'scorecard' && (
              <ScorecardView
                scorecard={replayedScorecard}
                matchId={DEFAULT_MATCH_ID}
                dbReady={dbReady}
                onJumpToSeq={handleJumpToSeq}
              />
            )}

            {activeTab === 'predict' && (
              <PredictPanel
                matchId={DEFAULT_MATCH_ID}
                token={token}
                isAuthenticated={authStatus === 'authenticated'}
                authStatus={authStatus}
                authRestoreError={authRestoreError}
                dbReady={dbReady}
                lastScoredTick={lastScoredTick}
                currentRunId={activeRunId}
                onRequestSignIn={() => setAccountOpen(true)}
                onRetrySession={() => void restoreSession()}
                onUnauthorized={handleUnauthorized}
              />
            )}

            {activeTab === 'chat' && (
              <ChatPanel
                matchId={DEFAULT_MATCH_ID}
                token={token}
                isAuthenticated={authStatus === 'authenticated'}
                authStatus={authStatus}
                authRestoreError={authRestoreError}
                currentUserId={user?.id ?? null}
                messages={chatMessages}
                loading={chatLoading}
                dbReady={dbReady}
                onRequestSignIn={() => setAccountOpen(true)}
                onRetrySession={() => void restoreSession()}
                onUnauthorized={handleUnauthorized}
              />
            )}

            {activeTab === 'ask' && (
              <AskPanel
                matchId={DEFAULT_MATCH_ID}
                dbReady={dbReady}
                onJumpToSeq={handleJumpToSeq}
              />
            )}

            {activeTab === 'leaderboard' && (
              <LeaderboardPanel
                matchId={DEFAULT_MATCH_ID}
                currentUserId={user?.id ?? null}
                dbReady={dbReady}
                lastScoredTick={lastScoredTick}
              />
            )}
          </div>
        </div>
      </main>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav
        aria-label="Mobile match navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.09] bg-[#080c13]/95 backdrop-blur-md pb-safe md:hidden"
      >
        <div className="grid grid-cols-6">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => selectTab(tab.id, false)}
                className={`relative flex min-h-[54px] min-w-0 flex-col items-center justify-center gap-1 px-0.5 text-[10px] font-medium transition ${
                  selected ? 'text-[#c6f135]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {selected && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-3 top-0 h-0.5 rounded-full bg-[#c6f135]"
                  />
                )}
                <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                <span className="truncate whitespace-nowrap">{tab.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Slide-Over Account & Admin Drawer */}
      <AccountDrawer
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
        user={user}
        authStatus={authStatus}
        authRestoreError={authRestoreError}
        onRetrySession={() => void restoreSession()}
        authMode={authMode}
        setAuthMode={setAuthMode}
        name={name}
        setName={setName}
        email={email}
        setEmail={setEmail}
        password={password}
        setPassword={setPassword}
        authBusy={authBusy}
        signOutBusy={signOutBusy}
        authMsg={authMsg}
        onSubmitAuth={handleAuthSubmit}
        onSignOut={() => void handleSignOut()}
        simBusy={simBusy}
        simMsg={simMsg}
        onSimulateAction={(action) => void handleSimulateAction(action)}
      />
    </div>
  );
}
