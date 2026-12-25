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
  ShieldCheck,
  SkipForward,
  Sparkles,
  Target,
  Trophy,
  Wifi,
  WifiOff,
  Zap,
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
import { AskPanel } from './components/AskPanel.tsx';
import { ChatPanel } from './components/ChatPanel.tsx';
import { LeaderboardPanel } from './components/LeaderboardPanel.tsx';
import { PredictPanel } from './components/PredictPanel.tsx';
import { RecapCard } from './components/RecapCard.tsx';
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

const TABS: { id: TabId; label: string; icon: typeof Activity }[] = [
  { id: 'feed', label: 'Feed', icon: Activity },
  { id: 'scorecard', label: 'Score', icon: BarChart3 },
  { id: 'predict', label: 'Predict', icon: Target },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask', icon: HelpCircle },
  { id: 'leaderboard', label: 'Leaders', icon: Trophy },
];

function commentarySourcePill(source: CommentarySource): { label: string; className: string } {
  if (source === 'ai_generated') {
    return {
      label: 'AI',
      className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (source === 'ai_cached') {
    return {
      label: 'AI cached',
      className: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    };
  }
  return {
    label: 'Template',
    className: 'border-slate-600 bg-slate-800 text-slate-300',
  };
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
    return { label: 'W', className: 'bg-red-500/20 text-red-300 border border-red-500/40' };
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
      className: 'bg-slate-700/60 text-slate-200 border border-slate-600/60',
    };
  }
  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.extraRuns}Lb`,
      className: 'bg-slate-700/60 text-slate-200 border border-slate-600/60',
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
      className: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45',
    };
  }
  if (ball.batRuns === 0) {
    return { label: '•', className: 'bg-slate-800 text-slate-400 border border-slate-700' };
  }
  return {
    label: String(ball.batRuns),
    className: 'bg-slate-800 text-slate-100 border border-slate-600',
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
  const [duplicatesSkipped, setDuplicatesSkipped] = useState(0);
  const [gapsRefetched, setGapsRefetched] = useState(0);
  const [lastReplayedCount, setLastReplayedCount] = useState(0);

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
    let dupCount = 0;

    for (const ball of incoming) {
      if (seenSeqsRef.current.has(ball.seq)) {
        dupCount += 1;
        continue;
      }
      seenSeqsRef.current.add(ball.seq);
      fresh.push(ball);
      if (ball.seq > lastSeqRef.current) {
        lastSeqRef.current = ball.seq;
      }
    }

    if (dupCount > 0) setDuplicatesSkipped((c) => c + dupCount);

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
          setGapsRefetched((c) => c + 1);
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
        setLastReplayedCount(msg.replayedCount);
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
      setAuthMsg({ kind: 'ok', text: `Signed in as ${data.user.name} (${data.user.role}).` });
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
      setSimMsg({ kind: 'ok', text: `Executed "${action}".` });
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

  return (
    <div className="min-h-screen bg-[#0b1117] text-slate-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-emerald-600 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white"
      >
        Skip to match centre
      </a>
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0b1117]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400"
              aria-hidden="true"
            >
              <Zap className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold tracking-tight text-white sm:text-base">
                Krikbuzz Live
              </h1>
              <p className="hidden text-[11px] text-slate-400 sm:block">
                Step away. Catch up. Never miss a ball.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <span
              role="status"
              aria-live="polite"
              aria-label={`WebSocket status: ${wsState}`}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-medium sm:gap-1.5 sm:px-2.5 sm:text-[11px] ${
                wsState === 'live'
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : wsState === 'replaying' || wsState === 'connecting' || wsState === 'reconnecting'
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    : 'border-red-500/40 bg-red-500/15 text-red-300'
              }`}
            >
              {wsState === 'live' ? (
                <Wifi className="h-3 w-3 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
              ) : (
                <WifiOff className="h-3 w-3 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
              )}
              {wsState.toUpperCase()}
            </span>
            <a
              href="#account-section"
              className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800 lg:hidden"
            >
              {user ? user.name.split(' ')[0] : 'Sign in'}
            </a>
            <button
              type="button"
              onClick={handleForceReconnect}
              aria-label="Reconnect live feed"
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-200 hover:bg-slate-800 sm:px-3"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Reconnect</span>
            </button>
          </div>
        </div>
      </header>

      <main
        id="main-content"
        className="mx-auto grid max-w-6xl gap-5 px-3 py-4 sm:px-4 lg:grid-cols-[1fr_320px]"
      >
        <div className="min-w-0 space-y-4">
          {(dbNeedsConfig || dbErrored) && (
            <section className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4">
              <div className="flex items-start gap-3">
                <Database className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                <div className="space-y-1.5 text-xs sm:text-sm">
                  <h2 className="font-semibold text-amber-200">
                    {dbNeedsConfig
                      ? 'MongoDB Atlas connection required'
                      : 'Unable to reach MongoDB Atlas'}
                  </h2>
                  <p className="text-amber-100/85">
                    {dbNeedsConfig
                      ? 'Configure these server secrets to enable live ball streaming, predictions, leaderboard, and moderated chat:'
                      : sysStatus?.dbError}
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-1 font-mono text-[11px]">
                    {['MONGODB_URI', 'JWT_SECRET', 'ADMIN_EMAIL', 'ADMIN_PASSWORD'].map((key) => (
                      <span
                        key={key}
                        className="rounded border border-amber-400/30 bg-[#0b1117]/70 px-2 py-0.5 text-amber-200"
                      >
                        {key}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          )}

          {gapWarning && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{gapWarning}</span>
            </div>
          )}

          {toast && (
            <div
              role="status"
              className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-xs font-medium text-emerald-200"
            >
              {toast}
            </div>
          )}

          {/* Fixed Broadcast Scoreboard */}
          <section className="rounded-xl border border-slate-800 bg-[#121a23] p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  {matchMeta?.title ?? 'Mumbai Mariners vs Bengaluru Blasters'} · Inn{' '}
                  {replayedScorecard.currentInnings}
                </p>
                <div className="mt-1.5 flex items-baseline gap-2.5 tabular-nums">
                  <span className="text-3xl font-bold text-white sm:text-4xl">
                    {currentInn.runs}/{currentInn.wickets}
                  </span>
                  <span className="text-base font-medium text-slate-300">
                    ({currentInn.overs} / {replayedScorecard.maxOvers}.0)
                  </span>
                </div>
                <p className="mt-1 text-xs text-emerald-300 sm:text-sm">
                  {currentInn.battingTeam} · CRR{' '}
                  <span className="font-semibold tabular-nums">
                    {currentInn.runRate.toFixed(2)}
                  </span>
                  {replayedScorecard.target !== null && (
                    <>
                      {' '}
                      · Target <span className="tabular-nums">{replayedScorecard.target}</span>
                      {replayedScorecard.requiredRunRate !== null &&
                        replayedScorecard.status !== 'completed' && (
                          <>
                            {' '}
                            · RRR{' '}
                            <span className="tabular-nums">
                              {replayedScorecard.requiredRunRate.toFixed(2)}
                            </span>
                          </>
                        )}
                    </>
                  )}
                </p>
                {replayedScorecard.result && (
                  <p className="mt-1 text-sm font-semibold text-amber-300">
                    {replayedScorecard.result}
                  </p>
                )}
              </div>

              <div className="space-y-2 text-right">
                <div className="flex items-center justify-end gap-1.5">
                  {recentStrip.length === 0 ? (
                    <span className="text-xs text-slate-500">No balls yet</span>
                  ) : (
                    recentStrip.map((b) => {
                      const badge = ballBadge(b);
                      return (
                        <span
                          key={b.seq}
                          title={`seq #${b.seq}`}
                          className={`flex h-7 min-w-[28px] items-center justify-center rounded px-1 text-[11px] font-bold tabular-nums ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      );
                    })
                  )}
                </div>
                <p className="font-mono text-[11px] tabular-nums text-slate-400">
                  seq #{lastSeqRef.current} · replayed {lastReplayedCount} · dupes{' '}
                  {duplicatesSkipped}
                </p>
                {dbReady && (
                  <button
                    type="button"
                    onClick={handleOpenCatchMeUp}
                    disabled={recapLoading}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {recapLoading ? 'Summarizing...' : 'Catch Me Up'}
                  </button>
                )}
              </div>
            </div>

            {currentInn.currentStriker && (
              <div className="mt-3.5 grid gap-1.5 border-t border-slate-800/80 pt-3 text-xs text-slate-300 sm:grid-cols-3">
                <div>
                  <span className="text-slate-500">Striker: </span>
                  <span className="font-medium text-white">{currentInn.currentStriker}*</span>
                </div>
                <div>
                  <span className="text-slate-500">Non-striker: </span>
                  <span className="font-medium text-slate-200">{currentInn.currentNonStriker}</span>
                </div>
                <div>
                  <span className="text-slate-500">Bowler: </span>
                  <span className="font-medium text-slate-200">{currentInn.currentBowler}</span>
                </div>
              </div>
            )}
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

          {/* Accessible Mobile-First Tabs */}
          <div
            role="tablist"
            aria-label="Match centre sections"
            className="grid grid-cols-6 gap-1 rounded-xl border border-slate-800 bg-[#121a23] p-1"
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
                  className={`flex min-h-[44px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 text-[10px] font-medium transition sm:flex-row sm:gap-1.5 sm:px-2 sm:text-xs ${
                    selected
                      ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/35'
                      : 'text-slate-400 border border-transparent hover:bg-slate-800/50 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate whitespace-nowrap">{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tab Panels */}
          <div id={`panel-${activeTab}`} role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
            {activeTab === 'feed' && (
              <section className="rounded-xl border border-slate-800 bg-[#121a23]">
                <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                  <h2 className="text-sm font-semibold text-white">Live Ball Feed</h2>
                  <span className="text-xs tabular-nums text-slate-400">
                    {balls.length} received · gap refetches {gapsRefetched}
                  </span>
                </div>
                {matchError && (
                  <div role="alert" className="border-b border-slate-800 px-4 py-3 text-xs text-red-300">
                    {matchError}
                  </div>
                )}
                {displayFeed.length === 0 ? (
                  <div className="px-4 py-10 text-center text-sm text-slate-400">
                    {dbReady
                      ? 'Waiting for the next delivery on /ws...'
                      : 'Connect MongoDB Atlas to start receiving live deliveries.'}
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-800/70">
                    {displayFeed.map((ball) => {
                      const badge = ballBadge(ball);
                      const commentary = commentaryByKey[`${ball.runId}:${ball.seq}`];
                      const commPill = commentary ? commentarySourcePill(commentary.source) : null;
                      const isHighlighted = highlightedSeq === ball.seq;
                      return (
                        <li
                          key={`${ball.matchId}:${ball.runId}:${ball.seq}`}
                          ref={(node) => {
                            if (node) ballRowRefs.current.set(ball.seq, node);
                            else ballRowRefs.current.delete(ball.seq);
                          }}
                          className={`flex items-start gap-3 px-4 py-3 text-sm transition ${
                            isHighlighted ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-400/60' : ''
                          }`}
                        >
                          <span
                            className={`mt-0.5 flex h-9 w-11 shrink-0 items-center justify-center rounded-md text-xs font-bold tabular-nums ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="truncate font-medium text-slate-100">
                              {describeBall(ball)}
                            </p>
                            <p className="text-xs text-slate-400">
                              Inn {ball.innings} · {ball.over}.{ball.ball}
                              {!ball.legal ? ' (illegal)' : ''} · {ball.bowler} to {ball.striker}
                            </p>
                            {commentary && commPill && (
                              <div className="flex items-start gap-1.5 pt-0.5 text-xs text-slate-300">
                                <span
                                  className={`mt-0.5 shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide ${commPill.className}`}
                                >
                                  {commPill.label}
                                </span>
                                <span className="leading-snug">{commentary.text}</span>
                              </div>
                            )}
                          </div>
                          <div className="text-right font-mono text-xs tabular-nums text-slate-400">
                            <div className="text-slate-200">#{ball.seq}</div>
                            <div className="max-w-[84px] truncate text-[10px] text-slate-500">
                              {ball.runId}
                            </div>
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

        {/* Sidebar: Auth & Admin Simulator */}
        <aside className="space-y-4">
          <section
            id="account-section"
            className="scroll-mt-16 rounded-xl border border-slate-800 bg-[#121a23] p-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                Account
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
                  className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign out
                </button>
              )}
            </div>

            {user ? (
              <div className="mt-3 space-y-1.5 rounded-lg border border-slate-800 bg-[#0b1117] p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white">{user.name}</span>
                  <span
                    className={`rounded px-2 py-0.5 font-mono uppercase ${
                      user.role === 'admin'
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {user.role}
                  </span>
                </div>
                <p className="text-slate-400">{user.email}</p>
                <p className="text-[11px] text-slate-500">
                  Bearer JWT held in React memory only.
                </p>
              </div>
            ) : (
              <form onSubmit={handleAuthSubmit} className="mt-3 space-y-2.5">
                <div className="grid grid-cols-2 rounded-lg border border-slate-800 bg-[#0b1117] p-0.5 text-xs">
                  <button
                    type="button"
                    aria-pressed={authMode === 'signup'}
                    onClick={() => setAuthMode('signup')}
                    className={`min-h-[36px] rounded-md font-medium ${
                      authMode === 'signup' ? 'bg-slate-800 text-white' : 'text-slate-400'
                    }`}
                  >
                    Sign up
                  </button>
                  <button
                    type="button"
                    aria-pressed={authMode === 'login'}
                    onClick={() => setAuthMode('login')}
                    className={`min-h-[36px] rounded-md font-medium ${
                      authMode === 'login' ? 'bg-slate-800 text-white' : 'text-slate-400'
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
                    className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0b1117] px-3 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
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
                  className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0b1117] px-3 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
                <input
                  type="password"
                  required
                  aria-label="Password"
                  autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'signup' ? 'Password (min 8 chars)' : 'Password'}
                  className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0b1117] px-3 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={authBusy}
                  className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-sm font-medium text-white transition hover:bg-emerald-500 disabled:opacity-60"
                >
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  {authBusy ? 'Working...' : authMode === 'signup' ? 'Create fan account' : 'Log in'}
                </button>
              </form>
            )}

            {authMsg && (
              <p
                role={authMsg.kind === 'err' ? 'alert' : 'status'}
                className={`mt-2.5 text-xs ${
                  authMsg.kind === 'ok' ? 'text-emerald-300' : 'text-red-300'
                }`}
              >
                {authMsg.text}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-slate-800 bg-[#121a23] p-4">
            <h2 className="text-sm font-semibold text-white">Simulator Control (Admin)</h2>
            <p className="mt-1 text-xs text-slate-400">
              Admin-only. Signed-out calls return 401; fan calls return 403.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void handleSimulateAction('step')}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
              >
                <SkipForward className="h-3.5 w-3.5" />
                Step ball
              </button>
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void handleSimulateAction('next_run')}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                New run
              </button>
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void handleSimulateAction('start')}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                Start loop
              </button>
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void handleSimulateAction('pause')}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Pause className="h-3.5 w-3.5" />
                Pause loop
              </button>
            </div>
            {simMsg && (
              <p
                role={simMsg.kind === 'err' ? 'alert' : 'status'}
                className={`mt-2.5 text-xs ${
                  simMsg.kind === 'ok' ? 'text-emerald-300' : 'text-red-300'
                }`}
              >
                {simMsg.text}
              </p>
            )}
          </section>

          {sysStatus && (
            <section className="rounded-xl border border-slate-800 bg-[#121a23] p-4 text-xs tabular-nums text-slate-400 space-y-1.5">
              <div className="flex justify-between">
                <span>Database</span>
                <span className={dbReady ? 'text-emerald-300' : 'text-amber-300'}>
                  {sysStatus.db}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Connected WS fans</span>
                <span className="text-slate-200">{sysStatus.connectedClients}</span>
              </div>
              <div className="flex justify-between">
                <span>Sim interval</span>
                <span className="text-slate-200">{sysStatus.simIntervalMs} ms</span>
              </div>
              <div className="flex justify-between">
                <span>Active runId</span>
                <span className="max-w-[130px] truncate font-mono text-slate-200">
                  {activeRunId ?? '—'}
                </span>
              </div>
            </section>
          )}
        </aside>
      </main>
    </div>
  );
}
