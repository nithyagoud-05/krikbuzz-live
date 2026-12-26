import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Database,
  HelpCircle,
  LogIn,
  LogOut,
  MessageSquare,
  Pause,
  Play,
  RefreshCw,
  Shield,
  SkipForward,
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
import { AskPanel } from './components/AskPanel.tsx';
import { ChatPanel } from './components/ChatPanel.tsx';
import { LeaderboardPanel } from './components/LeaderboardPanel.tsx';
import { PredictPanel } from './components/PredictPanel.tsx';
import { RecapCard } from './components/RecapCard.tsx';
import { PlayerAvatar, ResilientPhoto } from './components/ResilientPhoto.tsx';
import { ScorecardView } from './components/ScorecardView.tsx';
import { apiFetch, buildWsUrl } from './lib/api.ts';

interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
  createdAt: string;
}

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
type TabId = 'feed' | 'scorecard' | 'predict' | 'chat' | 'ask' | 'leaderboard';

const DEFAULT_MATCH_ID = 'demo';
const CURSOR_STORAGE_KEY = `krikbuzz:cursor:${DEFAULT_MATCH_ID}`;

const TABS: { id: TabId; label: string; shortLabel: string; icon: typeof Activity }[] = [
  { id: 'feed', label: 'Feed', shortLabel: 'Feed', icon: Activity },
  { id: 'scorecard', label: 'Scorecard', shortLabel: 'Score', icon: BarChart3 },
  { id: 'predict', label: 'Predict', shortLabel: 'Predict', icon: Target },
  { id: 'chat', label: 'Chat', shortLabel: 'Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask', shortLabel: 'Ask', icon: HelpCircle },
  { id: 'leaderboard', label: 'Leaderboard', shortLabel: 'Leaders', icon: Trophy },
];

function commentarySourceMeta(source: CommentarySource): { label: string; className: string } {
  if (source === 'ai_generated') {
    return { label: 'AI commentary', className: 'text-[#c6f135]' };
  }
  if (source === 'ai_cached') {
    return { label: 'AI cached', className: 'text-sky-300' };
  }
  return { label: 'Template', className: 'text-slate-500' };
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
      className: 'bg-rose-500/20 text-rose-300 border border-rose-500/45',
    };
  }
  if (ball.extraType === 'wide') {
    return {
      label: `${ball.extraRuns}Wd`,
      className: 'bg-amber-500/15 text-amber-300 border border-amber-500/35',
    };
  }
  if (ball.extraType === 'noball') {
    return {
      label: ball.batRuns > 0 ? `${ball.totalRuns}Nb` : 'Nb',
      className: 'bg-amber-500/15 text-amber-300 border border-amber-500/35',
    };
  }
  if (ball.extraType === 'bye') {
    return {
      label: `${ball.extraRuns}B`,
      className: 'bg-white/[0.06] text-slate-200 border border-white/10',
    };
  }
  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.extraRuns}Lb`,
      className: 'bg-white/[0.06] text-slate-200 border border-white/10',
    };
  }
  if (ball.batRuns === 6) {
    return {
      label: '6',
      className: 'bg-amber-400/20 text-amber-200 border border-amber-400/50',
    };
  }
  if (ball.batRuns === 4) {
    return {
      label: '4',
      className: 'bg-[#c6f135]/18 text-[#d8fa68] border border-[#c6f135]/45',
    };
  }
  if (ball.batRuns === 0) {
    return {
      label: '•',
      className: 'bg-white/[0.04] text-slate-500 border border-white/[0.08]',
    };
  }
  return {
    label: String(ball.batRuns),
    className: 'bg-white/[0.07] text-slate-100 border border-white/10',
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

  // Auth held strictly in React memory (never localStorage/sessionStorage).
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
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

  const recentStrip = useMemo(() => activeRunBalls.slice(-6), [activeRunBalls]);
  const recentFeed = useMemo(() => [...balls].reverse().slice(0, 40), [balls]);
  const displayFeed = useMemo(() => {
    if (highlightedSeq === null) return recentFeed;
    if (recentFeed.some((b) => b.seq === highlightedSeq)) return recentFeed;
    const target = balls.find((b) => b.seq === highlightedSeq);
    return target ? [target, ...recentFeed] : recentFeed;
  }, [balls, highlightedSeq, recentFeed]);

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
      setToken(data.token);
      setUser(data.user);
      setPassword('');
      setAuthMsg({ kind: 'ok', text: `Signed in as ${data.user.name}.` });
    } catch {
      setAuthMsg({ kind: 'err', text: 'Network error while authenticating.' });
    } finally {
      setAuthBusy(false);
    }
  };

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
  const currentInn = replayedScorecard.innings[replayedScorecard.currentInnings - 1];
  const otherInn = replayedScorecard.innings[replayedScorecard.currentInnings === 1 ? 1 : 0];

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

  const scoreAnimKey = `${activeRunId ?? 'none'}:${currentInn.runs}:${currentInn.wickets}:${currentInn.legalBalls}`;

  return (
    <div className="min-h-screen text-[#f4f7fb]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-[#c6f135] focus:px-3 focus:py-2 focus:text-xs focus:font-bold focus:text-[#090d14]"
      >
        Skip to match centre
      </a>

      {/* Compact Sticky Broadcast Header */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#090d14]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6">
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
                fill="#090d14"
              />
            </svg>
            <span className="font-display text-xl font-extrabold tracking-tight text-white sm:text-2xl">
              Krikbuzz <span className="text-[#c6f135]">Live</span>
            </span>
          </a>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-4">
            <span
              role="status"
              aria-live="polite"
              aria-label={`WebSocket status: ${wsState}`}
              className={`inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium sm:gap-1.5 sm:text-xs ${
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
                  <Wifi className="hidden h-3.5 w-3.5 sm:inline" aria-hidden="true" />
                </>
              ) : (
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{wsStatusLabel(wsState)}</span>
            </span>

            <a
              href="#account-section"
              aria-label={user ? `Account (${user.name})` : 'Account'}
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.04] px-2 text-xs font-medium text-slate-200 transition hover:border-white/20 hover:bg-white/[0.08] sm:px-3 lg:hidden"
            >
              <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">{user ? user.name.split(' ')[0] : 'Account'}</span>
            </a>

            <button
              type="button"
              onClick={handleForceReconnect}
              aria-label="Reconnect live feed"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.04] px-2 text-xs font-medium text-slate-200 transition hover:border-[#c6f135]/40 hover:text-white sm:px-3"
            >
              <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Reconnect</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Broadcast Layout */}
      <main
        id="main-content"
        className="mx-auto grid max-w-7xl gap-6 px-4 pb-28 pt-5 sm:px-6 sm:pb-10 lg:grid-cols-[minmax(0,1fr)_336px] lg:pt-6"
      >
        <div className="min-w-0 space-y-5">
          {(dbNeedsConfig || dbErrored) && (
            <section className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <Database className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
                <div className="space-y-2 text-xs sm:text-sm">
                  <h2 className="font-semibold text-amber-100">
                    {dbNeedsConfig
                      ? 'MongoDB Atlas connection required'
                      : 'Unable to reach MongoDB Atlas'}
                  </h2>
                  <p className="text-amber-100/80">
                    {dbNeedsConfig
                      ? 'Configure these server secrets to enable live ball streaming, predictions, leaderboard, and moderated chat:'
                      : sysStatus?.dbError}
                  </p>
                  <p className="font-mono text-[11px] text-amber-200/90">
                    MONGODB_URI · JWT_SECRET · ADMIN_EMAIL · ADMIN_PASSWORD
                  </p>
                </div>
              </div>
            </section>
          )}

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

          {/* HERO LIVE SCOREBOARD */}
          <section
            aria-label="Live match scoreboard"
            className="kb-hero-surface relative overflow-hidden rounded-2xl"
          >
            {/* Dramatic cricket batsman action photograph with local stadium fallback */}
            <ResilientPhoto
              src={heroBatsmanAction}
              fallbackSrc={stadiumBackdrop}
              alt="Cricket batsman playing a lofted drive under night stadium floodlights"
              loading="eager"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[74%_28%] opacity-[0.68] select-none sm:object-[78%_26%] sm:opacity-[0.76]"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#090d14]/95 via-[#0b1019]/80 to-[#090d14]/40"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090d14]/95 via-transparent to-[#090d14]/55"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#c6f135]/55 to-transparent"
            />

            <div className="relative p-5 sm:p-6">
              {/* Top fixture line */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-300">
                  <span className="truncate font-semibold text-white">
                    {matchMeta?.title ?? 'Mumbai Mariners vs Bengaluru Blasters'}
                  </span>
                  {matchMeta?.venue && (
                    <>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="hidden text-slate-400 sm:inline">{matchMeta.venue}</span>
                    </>
                  )}
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span className="text-slate-400">
                    Innings {replayedScorecard.currentInnings} of 2
                  </span>
                </div>

                <span
                  className={`inline-flex items-center gap-1.5 font-display text-sm font-bold tracking-wider uppercase ${
                    replayedScorecard.status === 'live'
                      ? 'text-rose-400'
                      : replayedScorecard.status === 'innings_break'
                        ? 'text-amber-300'
                        : 'text-[#c6f135]'
                  }`}
                >
                  {replayedScorecard.status === 'live' && (
                    <span
                      className="h-2 w-2 rounded-full bg-rose-500 animate-live-beacon"
                      aria-hidden="true"
                    />
                  )}
                  {matchStatusText}
                </span>
              </div>

              {/* Center Score + Right Over Sequence */}
              <div className="mt-5 grid gap-6 md:grid-cols-[1fr_auto] md:items-end">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-200 sm:text-base">
                    {currentInn.battingTeam}
                  </p>

                  <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
                    <div
                      key={scoreAnimKey}
                      className="animate-score-tick font-display text-6xl font-extrabold leading-none tracking-tight text-white sm:text-7xl"
                    >
                      {currentInn.runs}
                      <span className="mx-0.5 text-slate-500">/</span>
                      <span className="text-slate-200">{currentInn.wickets}</span>
                    </div>
                    <span className="font-mono text-base font-medium text-slate-300 sm:text-lg">
                      {currentInn.overs}
                      <span className="text-slate-500"> / {replayedScorecard.maxOvers}.0 ov</span>
                    </span>
                  </div>

                  {/* Run rates & comparison baseline */}
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300 sm:text-sm">
                    <span>
                      <span className="text-slate-400">CRR </span>
                      <strong className="font-mono font-semibold text-[#c6f135] tabular-nums">
                        {currentInn.runRate.toFixed(2)}
                      </strong>
                    </span>
                    {replayedScorecard.target !== null && (
                      <>
                        <span aria-hidden="true" className="text-slate-700">·</span>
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
                          <span aria-hidden="true" className="text-slate-700">·</span>
                          <span>
                            <span className="text-slate-400">RRR </span>
                            <strong className="font-mono font-semibold text-amber-300 tabular-nums">
                              {replayedScorecard.requiredRunRate.toFixed(2)}
                            </strong>
                          </span>
                        </>
                      )}
                    {replayedScorecard.currentInnings === 2 && otherInn.legalBalls > 0 && (
                      <>
                        <span aria-hidden="true" className="hidden text-slate-700 sm:inline">·</span>
                        <span className="hidden text-xs text-slate-400 sm:inline tabular-nums">
                          {otherInn.battingTeam}: {otherInn.runs}/{otherInn.wickets} ({otherInn.overs})
                        </span>
                      </>
                    )}
                  </div>

                  {replayedScorecard.result && (
                    <p className="mt-2.5 text-sm font-semibold text-[#c6f135]">
                      {replayedScorecard.result}
                    </p>
                  )}
                </div>

                {/* Recent 6 balls + Catch Me Up action */}
                <div className="flex flex-col items-start gap-3 md:items-end">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {recentStrip.length === 0 ? (
                      <span className="text-xs text-slate-500">Waiting for first delivery</span>
                    ) : (
                      recentStrip.map((b, idx) => {
                        const badge = ballBadge(b);
                        const isLatest = idx === recentStrip.length - 1;
                        return (
                          <span
                            key={b.seq}
                            title={`Ball #${b.seq}`}
                            className={`flex h-9 min-w-[36px] items-center justify-center rounded-lg px-1.5 font-mono text-xs font-semibold tabular-nums transition ${badge.className} ${
                              isLatest ? 'ring-1 ring-[#c6f135]/50' : ''
                            }`}
                          >
                            {badge.label}
                          </span>
                        );
                      })
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 md:justify-end">
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      Ball #{lastSeqRef.current}
                    </span>
                    {dbReady && (
                      <button
                        type="button"
                        onClick={handleOpenCatchMeUp}
                        disabled={recapLoading}
                        className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#c6f135] px-3.5 text-xs font-bold text-[#090d14] transition hover:bg-[#d5f75c] active:scale-[0.98] disabled:opacity-50"
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        {recapLoading ? 'Summarizing...' : 'Catch Me Up'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Hairline progress meter */}
              <div className="mt-5">
                <div className="flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                  <span>
                    {replayedScorecard.target !== null
                      ? `Chase progress (${Math.max(0, replayedScorecard.target - currentInn.runs)} needed)`
                      : `Innings progress (${currentInn.legalBalls}/${maxLegalBalls} legal balls)`}
                  </span>
                  <span className="font-mono text-slate-300">{progressPct}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-[#c6f135] transition-transform duration-300 origin-left"
                    style={{ transform: `scaleX(${Math.max(0.01, progressPct / 100)})` }}
                  />
                </div>
              </div>

              {/* Active Crease Players */}
              {currentInn.currentStriker && (
                <div className="mt-5 grid grid-cols-1 gap-3 border-t border-white/[0.1] pt-4 text-xs sm:grid-cols-3">
                  <div className="flex items-center justify-between gap-2.5 sm:justify-start">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PlayerAvatar name={currentInn.currentStriker} accent="lime" size="md" />
                      <div className="min-w-0">
                        <span className="block text-[11px] text-slate-400">Striker</span>
                        <div className="truncate font-semibold text-white sm:text-sm">
                          {currentInn.currentStriker}
                          <span className="ml-1 text-[#c6f135]">*</span>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2.5 sm:justify-start">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PlayerAvatar name={currentInn.currentNonStriker ?? 'N'} size="md" />
                      <div className="min-w-0">
                        <span className="block text-[11px] text-slate-400">Non-striker</span>
                        <div className="truncate font-medium text-slate-200 sm:text-sm">
                          {currentInn.currentNonStriker}
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2.5 sm:justify-start">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <PlayerAvatar name={currentInn.currentBowler ?? 'B'} accent="amber" size="md" />
                      <div className="min-w-0">
                        <span className="block text-[11px] text-slate-400">Bowler</span>
                        <div className="truncate font-medium text-slate-200 sm:text-sm">
                          {currentInn.currentBowler}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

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

          {/* Desktop & Tablet Underline Navigation Bar */}
          <div
            role="tablist"
            aria-label="Match centre sections"
            className="hidden sm:flex items-center gap-1 overflow-x-auto border-b border-white/[0.08]"
          >
            {TABS.map((tab, idx) => {
              const Icon = tab.icon;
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
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap px-4 text-sm font-medium transition ${
                    selected
                      ? 'text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${selected ? 'text-[#c6f135]' : 'text-slate-500'}`}
                    aria-hidden="true"
                  />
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
          </div>

          {/* Tab Panels */}
          <div id={`panel-${activeTab}`} role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
            {activeTab === 'feed' && (
              <section className="kb-surface overflow-hidden rounded-2xl">
                <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
                  <h2 className="font-display text-lg font-bold tracking-wide text-white">
                    Live Ball Feed
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-slate-400">
                    {displayFeed.length} recent balls
                  </span>
                </div>
                {matchError && (
                  <div
                    role="alert"
                    className="border-b border-white/[0.08] bg-rose-500/10 px-5 py-3 text-xs text-rose-200"
                  >
                    {matchError}
                  </div>
                )}
                {displayFeed.length === 0 ? (
                  <div className="px-5 py-12 text-center">
                    {dbReady ? (
                      <div className="mx-auto max-w-sm space-y-3">
                        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.05] text-[#c6f135]">
                          <Activity className="h-5 w-5" aria-hidden="true" />
                        </div>
                        <p className="text-sm font-medium text-slate-200">
                          Waiting for the next delivery
                        </p>
                        <p className="text-xs text-slate-500">
                          Deliveries stream automatically as soon as they are recorded.
                        </p>
                        <div className="space-y-2 pt-2">
                          <div className="h-3 w-3/4 mx-auto rounded bg-white/[0.06] animate-skeleton" />
                          <div className="h-3 w-1/2 mx-auto rounded bg-white/[0.04] animate-skeleton" />
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-slate-400">
                        Connect MongoDB Atlas to start receiving live deliveries.
                      </p>
                    )}
                  </div>
                ) : (
                  <ul className="divide-y divide-white/[0.06]">
                    {displayFeed.map((ball, idx) => {
                      const badge = ballBadge(ball);
                      const commentary = commentaryByKey[`${ball.runId}:${ball.seq}`];
                      const commMeta = commentary ? commentarySourceMeta(commentary.source) : null;
                      const isHighlighted = highlightedSeq === ball.seq;
                      return (
                        <li
                          key={`${ball.matchId}:${ball.runId}:${ball.seq}`}
                          ref={(node) => {
                            if (node) ballRowRefs.current.set(ball.seq, node);
                            else ballRowRefs.current.delete(ball.seq);
                          }}
                          className={`flex items-start gap-3.5 px-4 py-3.5 transition sm:px-5 ${
                            idx === 0 ? 'animate-ball-arrive' : ''
                          } ${
                            isHighlighted
                              ? 'bg-[#c6f135]/10 ring-1 ring-inset ring-[#c6f135]/45'
                              : 'hover:bg-white/[0.025]'
                          }`}
                        >
                          <span
                            className={`mt-0.5 flex h-10 w-11 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold tabular-nums ${badge.className}`}
                          >
                            {badge.label}
                          </span>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-start justify-between gap-3">
                              <p className="min-w-0 font-semibold text-white text-sm leading-snug">
                                {describeBall(ball)}
                              </p>
                              <span className="shrink-0 font-mono text-xs tabular-nums text-slate-400">
                                {ball.over}.{ball.ball}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400">
                              <span>Inn {ball.innings}</span>
                              {!ball.legal && <span className="text-amber-300"> · illegal</span>}
                              <span aria-hidden="true"> · </span>
                              <span>
                                {ball.bowler} to {ball.striker}
                              </span>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono text-slate-500">#{ball.seq}</span>
                            </p>
                            {commentary && commMeta && (
                              <p className="pt-1 text-xs leading-relaxed text-slate-300">
                                <span className={`font-semibold ${commMeta.className}`}>
                                  {commMeta.label}
                                </span>
                                <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                                <span>{commentary.text}</span>
                              </p>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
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
                dbReady={dbReady}
                lastScoredTick={lastScoredTick}
                currentRunId={activeRunId}
              />
            )}

            {activeTab === 'chat' && (
              <ChatPanel
                matchId={DEFAULT_MATCH_ID}
                token={token}
                currentUserId={user?.id ?? null}
                messages={chatMessages}
                loading={chatLoading}
                dbReady={dbReady}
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

        {/* Right Sidebar: Account, Admin Console (role-gated), Match Pulse */}
        <aside className="space-y-5">
          <section
            id="account-section"
            className="kb-surface scroll-mt-20 rounded-2xl p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold tracking-wide text-white">
                {user ? 'Profile' : 'Fan Account'}
              </h2>
              {user && (
                <button
                  type="button"
                  onClick={() => {
                    setToken(null);
                    setUser(null);
                    setAuthMsg(null);
                    setSimMsg(null);
                  }}
                  className="inline-flex min-h-[32px] items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  Sign out
                </button>
              )}
            </div>

            {user ? (
              <div className="mt-4 space-y-3">
                <div className="flex items-center gap-3">
                  <div
                    aria-hidden="true"
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl font-display text-lg font-bold ${
                      user.role === 'admin'
                        ? 'bg-amber-400/20 text-amber-300 border border-amber-400/40'
                        : 'bg-[#c6f135]/15 text-[#c6f135] border border-[#c6f135]/35'
                    }`}
                  >
                    {getInitials(user.name)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-semibold text-white">{user.name}</span>
                      <span className="text-[11px] font-medium text-slate-400 capitalize">
                        · {user.role}
                      </span>
                    </div>
                    <p className="truncate text-xs text-slate-400">{user.email}</p>
                  </div>
                </div>
                <p className="border-t border-white/[0.06] pt-3 text-xs text-slate-500">
                  Session clears when you refresh or sign out.
                </p>
              </div>
            ) : (
              <form onSubmit={handleAuthSubmit} className="mt-4 space-y-3">
                <div className="grid grid-cols-2 rounded-lg bg-[#0b1019] p-1 text-xs">
                  <button
                    type="button"
                    aria-pressed={authMode === 'signup'}
                    onClick={() => setAuthMode('signup')}
                    className={`min-h-[38px] rounded-md font-semibold transition ${
                      authMode === 'signup'
                        ? 'bg-white/[0.1] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Sign up
                  </button>
                  <button
                    type="button"
                    aria-pressed={authMode === 'login'}
                    onClick={() => setAuthMode('login')}
                    className={`min-h-[38px] rounded-md font-semibold transition ${
                      authMode === 'login'
                        ? 'bg-white/[0.1] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Log in
                  </button>
                </div>

                {authMode === 'signup' && (
                  <input
                    type="text"
                    required
                    aria-label="Display name"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Display name"
                    className="min-h-[44px] w-full rounded-lg border border-white/10 bg-[#0b1019] px-3.5 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none"
                  />
                )}
                <input
                  type="email"
                  required
                  aria-label="Email address"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email address"
                  className="min-h-[44px] w-full rounded-lg border border-white/10 bg-[#0b1019] px-3.5 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none"
                />
                <input
                  type="password"
                  required
                  aria-label="Password"
                  autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'signup' ? 'Password (min 8 chars)' : 'Password'}
                  className="min-h-[44px] w-full rounded-lg border border-white/10 bg-[#0b1019] px-3.5 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={authBusy}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#c6f135] px-4 text-sm font-bold text-[#090d14] transition hover:bg-[#d5f75c] active:scale-[0.99] disabled:opacity-60"
                >
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  {authBusy ? 'Working...' : authMode === 'signup' ? 'Create account' : 'Log in'}
                </button>
              </form>
            )}

            {authMsg && (
              <p
                role={authMsg.kind === 'err' ? 'alert' : 'status'}
                className={`mt-3 text-xs font-medium ${
                  authMsg.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {authMsg.text}
              </p>
            )}
          </section>

          {/* Admin-Only Controls — strictly role-gated */}
          {user?.role === 'admin' && (
            <section className="rounded-2xl border border-amber-400/25 bg-amber-500/[0.05] p-5">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-amber-300" aria-hidden="true" />
                <h2 className="font-display text-lg font-bold tracking-wide text-amber-100">
                  Admin Simulator
                </h2>
              </div>
              <p className="mt-1 text-xs text-amber-100/70">
                Match operator controls for stepping deliveries and managing the live loop.
              </p>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => void handleSimulateAction('step')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#0b1019] px-3 text-xs font-semibold text-white transition hover:border-amber-300/40 hover:bg-white/[0.06] disabled:opacity-50"
                >
                  <SkipForward className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                  Step ball
                </button>
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => void handleSimulateAction('next_run')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#0b1019] px-3 text-xs font-semibold text-white transition hover:border-amber-300/40 hover:bg-white/[0.06] disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                  New run
                </button>
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => void handleSimulateAction('start')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Start loop
                </button>
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => void handleSimulateAction('pause')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/12 px-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  Pause loop
                </button>
              </div>
              {simMsg && (
                <p
                  role={simMsg.kind === 'err' ? 'alert' : 'status'}
                  className={`mt-3 text-xs font-medium ${
                    simMsg.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {simMsg.text}
                </p>
              )}
            </section>
          )}

          {/* Match Details Panel */}
          {sysStatus && (
            <section className="kb-surface rounded-2xl p-5">
              <h2 className="font-display text-lg font-bold tracking-wide text-white">
                Match Info
              </h2>
              <dl className="mt-3 divide-y divide-white/[0.06] text-xs tabular-nums">
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-slate-400">Database</dt>
                  <dd
                    className={`font-medium capitalize ${
                      dbReady ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {sysStatus.db.replace('_', ' ')}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-slate-400">Fans watching</dt>
                  <dd className="font-mono font-medium text-white">
                    {sysStatus.connectedClients}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-slate-400">Ball cadence</dt>
                  <dd className="font-mono font-medium text-slate-200">
                    {(sysStatus.simIntervalMs / 1000).toFixed(1)}s
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-slate-400">Active run</dt>
                  <dd className="max-w-[140px] truncate font-mono text-slate-200">
                    {activeRunId ?? '—'}
                  </dd>
                </div>
              </dl>
            </section>
          )}
        </aside>
      </main>

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav
        aria-label="Mobile match navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/[0.08] bg-[#0b1019]/95 backdrop-blur-md pb-safe sm:hidden"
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
                onClick={() => setActiveTab(tab.id)}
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
    </div>
  );
}
