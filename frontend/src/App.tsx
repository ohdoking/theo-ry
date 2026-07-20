import { useState, useEffect, useRef, useCallback, type FormEvent } from 'react';
import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import confetti from 'canvas-confetti';
import { Send, ArrowRightCircle, Trash2, PauseCircle, Activity, Zap, AlertTriangle, CheckCircle2, DollarSign, Link2 } from 'lucide-react';
import DemoFlow from './DemoFlow';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Skill {
  skill_id: string;
  skill_name: string;
  description: string;
  response_script: string;
  status: 'ACTIVE' | 'PENDING_APPROVAL' | 'DISABLED' | 'REQUIRES_EXPERT_VALIDATION';
  specialist_category?: string;
  price_eur?: number;
  created_at?: string;
  updated_at?: string;
}

interface PoolMetrics {
  unresolved_count: number;
  unique_count: number;
  top_patterns: string[];
  oldest_entry: string | null;
}

interface ChatMessage {
  type: 'user' | 'log' | 'response';
  text?: string;
  message?: string;
  status?: string;
}

interface HealthStatus {
  status: string;
  ollama: boolean;
  model: string;
  stripe: boolean;
  stripe_connect: boolean;
  smtp: boolean;
}

interface Specialist {
  specialist_id: string;
  name: string;
  category: string;
  email: string;
  phone: string;
  available: boolean;
  stripe_account_id?: string;
  created_at: string;
}

interface Job {
  job_id: string;
  tenant_message: string;
  category: string;
  specialist_id: string | null;
  specialist_name: string | null;
  price_eur: number;
  status: 'PENDING_PAYMENT' | 'ASSIGNED' | 'COMPLETED' | 'CANCELLED';
  stripe_session_id: string | null;
  stripe_payment_intent: string | null;
  linked_skill_id: string | null;
  payout_id: string | null;
  payout_status: 'NONE' | 'PAID' | 'FAILED';
  payout_amount_eur: number | null;
  created_at: string;
  updated_at: string;
}

const API = 'http://localhost:8000';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function Toast({ message, type }: { message: string; type: 'success' | 'error' | 'info' }) {
  const colors: Record<string, string> = {
    success: 'bg-emerald-600',
    error: 'bg-red-600',
    info: 'bg-blue-600',
  };
  const Icon = type === 'success' ? CheckCircle2 : type === 'error' ? AlertTriangle : Activity;
  return (
    <div className={`${colors[type]} text-white px-4 py-3 rounded-xl shadow-2xl text-sm font-medium flex items-center gap-2 animate-in slide-in-from-bottom-4`}>
      <Icon className="w-4 h-4 shrink-0" />
      {message}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const cfg: Record<string, { color: string; dot: string }> = {
    ACTIVE:                    { color: 'text-emerald-400 bg-emerald-400/10 border-emerald-400/20', dot: 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]' },
    PENDING_APPROVAL:          { color: 'text-yellow-400 bg-yellow-400/10 border-yellow-400/20', dot: 'bg-yellow-400' },
    REQUIRES_EXPERT_VALIDATION:{ color: 'text-orange-400 bg-orange-400/10 border-orange-400/20', dot: 'bg-orange-400 animate-pulse' },
    DISABLED:                  { color: 'text-gray-500 bg-gray-500/10 border-gray-500/20', dot: 'bg-gray-500' },
  };
  const c = cfg[status] ?? cfg.DISABLED;
  return (
    <span className={`inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${c.color}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${c.dot}`} />
      {status.replace('_', ' ')}
    </span>
  );
}

// ─── Main App (Original) ────────────────────────────────────────────────────────

function OriginalApp() {
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [wsStatus, setWsStatus] = useState<'connected' | 'disconnected'>('disconnected');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [inputValue, setInputValue] = useState('');

  const [poolMetrics, setPoolMetrics] = useState<PoolMetrics>({ unresolved_count: 0, unique_count: 0, top_patterns: [], oldest_entry: null });
  const [skills, setSkills] = useState<Skill[]>([]);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [specialists, setSpecialists] = useState<Specialist[]>([]);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [loadingSkillId, setLoadingSkillId] = useState<string | null>(null);
  const [isClearingPool, setIsClearingPool] = useState(false);
  const [dispatchingSkillId, setDispatchingSkillId] = useState<string | null>(null);
  const [payouttingJobId, setPayouttingJobId] = useState<string | null>(null);
  const [linkingAccountId, setLinkingAccountId] = useState<string | null>(null);

  const [toasts, setToasts] = useState<{ id: number; message: string; type: 'success' | 'error' | 'info' }[]>([]);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const toastId = useRef(0);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success') => {
    const id = ++toastId.current;
    setToasts(p => [...p, { id, message, type }]);
    setTimeout(() => setToasts(p => p.filter(t => t.id !== id)), 4000);
  }, []);

  // ── Data fetching ────────────────────────────────────────────────────────────

  const fetchSkills = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/v1/skills`);
      setSkills(await res.json());
    } catch { /* silent */ }
  }, []);

  const fetchPool = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/v1/pool`);
      setPoolMetrics(await res.json());
    } catch { /* silent */ }
  }, []);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/v1/health`);
      setHealth(await res.json());
    } catch { setHealth(null); }
  }, []);

  const fetchJobs = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/v1/jobs`);
      setJobs(await res.json());
    } catch { /* silent */ }
  }, []);

  const fetchSpecialists = useCallback(async () => {
    try {
      const res = await fetch(`${API}/api/v1/specialists`);
      setSpecialists(await res.json());
    } catch { /* silent */ }
  }, []);

  useEffect(() => {
    fetchSkills(); fetchPool(); fetchHealth(); fetchJobs(); fetchSpecialists();
    const poll = setInterval(() => { fetchPool(); fetchHealth(); fetchJobs(); }, 3000);
    return () => clearInterval(poll);
  }, [fetchSkills, fetchPool, fetchHealth, fetchJobs, fetchSpecialists]);

  // ── WebSocket ────────────────────────────────────────────────────────────────

  useEffect(() => {
    let socket: WebSocket;
    let retryTimer: ReturnType<typeof setTimeout>;

    const connect = () => {
      socket = new WebSocket(`ws://localhost:8000/ws/tenant`);
      socket.onopen = () => { setWsStatus('connected'); setWs(socket); };
      socket.onclose = () => {
        setWsStatus('disconnected'); setWs(null);
        retryTimer = setTimeout(connect, 3000);
      };
      socket.onmessage = (e) => {
        const data = JSON.parse(e.data);
        if (data.type === 'log') {
          setChatMessages(p => [...p, { type: 'log', message: data.message }]);
        } else if (data.type === 'response') {
          setChatMessages(p => [...p, { type: 'response', status: data.status, text: data.text }]);
          fetchPool();
        }
      };
    };
    connect();
    return () => { clearTimeout(retryTimer); socket?.close(); };
  }, [fetchPool]);

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [chatMessages]);

  // ── Actions ──────────────────────────────────────────────────────────────────

  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    if (!inputValue.trim() || !ws || wsStatus !== 'connected') return;
    setChatMessages(p => [...p, { type: 'user', text: inputValue.trim() }]);
    ws.send(inputValue.trim());
    setInputValue('');
  };

  const handleAnalyze = async () => {
    if (poolMetrics.unresolved_count < 3) {
      showToast('Need at least 3 logs in the pool to trigger analysis', 'error'); return;
    }
    setIsAnalyzing(true);
    try {
      const res = await fetch(`${API}/api/v1/cron/analyze`, { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.skill) {
        showToast('🧠 AI generated a new skill proposal!');
        fetchSkills(); fetchPool();
      } else {
        showToast(data.message || data.detail || 'Analysis skipped', 'info');
      }
    } catch { showToast('Error connecting to backend', 'error'); }
    finally { setIsAnalyzing(false); }
  };

  const handleApprove = async (skillId: string) => {
    setLoadingSkillId(skillId);
    try {
      const res = await fetch(`${API}/api/v1/skills/${skillId}/approve`, { method: 'POST' });
      if (res.ok) {
        confetti({ particleCount: 120, spread: 80, origin: { y: 0.6 }, colors: ['#3b82f6', '#10b981', '#a78bfa', '#ffffff'] });
        showToast('🚀 Skill deployed to production!');
        fetchSkills();
      }
    } catch { showToast('Error deploying skill', 'error'); }
    finally { setLoadingSkillId(null); }
  };

  const handleDisable = async (skillId: string) => {
    setLoadingSkillId(skillId);
    try {
      const res = await fetch(`${API}/api/v1/skills/${skillId}/disable`, { method: 'POST' });
      if (res.ok) { showToast('Skill disabled', 'info'); fetchSkills(); }
    } catch { showToast('Error disabling skill', 'error'); }
    finally { setLoadingSkillId(null); }
  };

  const handleDeleteSkill = async (skillId: string) => {
    setLoadingSkillId(skillId);
    try {
      const res = await fetch(`${API}/api/v1/skills/${skillId}`, { method: 'DELETE' });
      if (res.ok) { showToast('Skill deleted', 'info'); fetchSkills(); }
    } catch { showToast('Error deleting skill', 'error'); }
    finally { setLoadingSkillId(null); }
  };

  const handleClearPool = async () => {
    if (!confirm('Flush the entire unresolved pool? This cannot be undone.')) return;
    setIsClearingPool(true);
    try {
      await fetch(`${API}/api/v1/pool`, { method: 'DELETE' });
      showToast('Pool cleared', 'info'); fetchPool();
    } catch { showToast('Error clearing pool', 'error'); }
    finally { setIsClearingPool(false); }
  };

  const handlePayout = async (jobId: string) => {
    if (!confirm('Process payout to specialist for this job?')) return;
    setPayouttingJobId(jobId);
    try {
      const res = await fetch(`${API}/api/v1/jobs/${jobId}/payout`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        showToast(`€${data.payout_amount_eur.toFixed(2)} paid to ${data.specialist_name}`, 'success');
        fetchJobs();
      } else {
        showToast(data.detail || 'Payout failed', 'error');
      }
    } catch { showToast('Error processing payout', 'error'); }
    finally { setPayouttingJobId(null); }
  };

  const handleLinkAccount = async (specialistId: string) => {
    const accountId = prompt('Enter Stripe Connect account ID (e.g., acct_...)');
    if (!accountId) return;
    setLinkingAccountId(specialistId);
    try {
      const res = await fetch(`${API}/api/v1/specialists/${specialistId}/connect-account`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_id: accountId }),
      });
      if (res.ok) {
        showToast('Stripe Connect account linked successfully', 'success');
        fetchSpecialists();
      } else {
        const data = await res.json();
        showToast(data.detail || 'Failed to link account', 'error');
      }
    } catch { showToast('Error linking account', 'error'); }
    finally { setLinkingAccountId(null); }
  };

  const handleCompleteJob = async (jobId: string) => {
    if (!confirm('Mark this job as completed?')) return;
    try {
      const res = await fetch(`${API}/api/v1/jobs/${jobId}/complete`, { method: 'POST' });
      if (res.ok) {
        showToast('Job marked as completed', 'success');
        fetchJobs();
      } else {
        showToast('Failed to complete job', 'error');
      }
    } catch { showToast('Error completing job', 'error'); }
  };

  // ── Derived state ────────────────────────────────────────────────────────────

  const handleDispatchValidation = async (skill: Skill) => {
    if (!confirm(`This will create a Stripe checkout for €${skill.price_eur ?? '?'} to send a specialist to validate the "${skill.skill_name}" fix. Continue?`)) return;
    setDispatchingSkillId(skill.skill_id);
    try {
      const res = await fetch(`${API}/api/v1/skills/${skill.skill_id}/dispatch-validate`, { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.checkout_url) {
        showToast(`Redirecting to payment for ${data.specialist.name}…`, 'info');
        setTimeout(() => window.open(data.checkout_url, '_blank'), 800);
        fetchSkills();
      } else {
        showToast(data.detail || 'Dispatch failed', 'error');
      }
    } catch { showToast('Error connecting to backend', 'error'); }
    finally { setDispatchingSkillId(null); }
  };

  const activeSkills = skills.filter(s => s.status === 'ACTIVE');
  const pendingSkills = skills.filter(s => s.status === 'PENDING_APPROVAL');
  const disabledSkills = skills.filter(s => s.status === 'DISABLED');
  const poolReady = poolMetrics.unresolved_count >= 3;

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white font-sans">

      {/* ── Navbar ── */}
      <header className="bg-slate-900/80 backdrop-blur-xl border-b border-slate-700/50 px-8 py-4 flex items-center justify-between shrink-0 z-20 shadow-2xl">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 via-purple-500 to-pink-500 flex items-center justify-center font-black text-sm shadow-lg shadow-purple-500/30 animate-pulse">AI</div>
          <div>
            <h1 className="text-lg font-bold tracking-tight leading-none bg-gradient-to-r from-blue-400 to-purple-400 bg-clip-text text-transparent">Self-Evolving Operations</h1>
            <p className="text-xs text-slate-400 mt-1 font-medium">Property Agent · v2.0</p>
          </div>
        </div>
        <div className="flex items-center gap-6">
          {/* Demo Link */}
          <Link to="/demo" className="text-sm bg-gradient-to-r from-purple-500 to-pink-500 hover:from-purple-400 hover:to-pink-400 text-white px-4 py-1.5 rounded-full font-medium transition-all shadow-lg shadow-purple-500/25">
            Demo Flow
          </Link>
          {/* Ollama health */}
          <div className="flex items-center gap-2.5 text-sm bg-slate-800/50 px-3 py-1.5 rounded-full border border-slate-700/50">
            <Zap className="w-4 h-4 text-purple-400" />
            <span className="text-slate-300 font-medium">{health?.model ?? 'ollama'}</span>
            <span className={`w-2.5 h-2.5 rounded-full ${health?.ollama ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-red-500'} animate-pulse`} />
          </div>
          {/* WebSocket */}
          <div className="flex items-center gap-2.5 text-sm bg-slate-800/50 px-3 py-1.5 rounded-full border border-slate-700/50">
            <span className={`w-2.5 h-2.5 rounded-full animate-pulse ${wsStatus === 'connected' ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-red-500'}`} />
            <span className="text-slate-300 font-medium">{wsStatus === 'connected' ? 'WS Live' : 'Disconnected'}</span>
          </div>
        </div>
      </header>

      {/* ── Main ── */}
      <div className="flex flex-1 overflow-hidden">

        {/* ── Left: Tenant Simulator ── */}
        <div className="w-[420px] shrink-0 flex flex-col border-r border-slate-700/50 bg-slate-900/50 backdrop-blur">
          <div className="px-6 py-4 border-b border-slate-700/50 bg-gradient-to-r from-blue-500/10 to-purple-500/10">
            <h2 className="text-sm font-bold text-blue-400 uppercase tracking-wider flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
              Tenant Simulator
            </h2>
          </div>

          <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
            {chatMessages.length === 0 && (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-blue-500/20 to-purple-500/20 flex items-center justify-center">
                    <Send className="w-8 h-8 text-blue-400" />
                  </div>
                  <p className="text-slate-500 text-sm font-medium">Send a message to simulate<br />a tenant query.</p>
                </div>
              </div>
            )}
            {chatMessages.map((msg, i) => (
              <div key={i} className={`flex ${msg.type === 'user' ? 'justify-end' : 'justify-start'}`}>
                {msg.type === 'user' && (
                  <div className="bg-gradient-to-br from-blue-500 to-blue-600 text-white rounded-2xl rounded-tr-sm px-5 py-3 max-w-[85%] text-sm shadow-lg shadow-blue-500/25 font-medium">{msg.text}</div>
                )}
                {msg.type === 'log' && (
                  <div className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-800/50 border border-slate-700/50 text-xs text-slate-400 font-mono">
                    <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
                    {msg.message}
                  </div>
                )}
                {msg.type === 'response' && (
                  <div className={`border rounded-2xl rounded-tl-sm px-5 py-4 max-w-[85%] text-sm shadow-lg ${msg.status === 'AUTO_RESOLVED' ? 'bg-gradient-to-br from-emerald-900/30 to-emerald-800/20 border-emerald-500/30' : 'bg-gradient-to-br from-red-900/30 to-red-800/20 border-red-500/30'}`}>
                    <div className={`flex items-center gap-2 mb-2 ${msg.status === 'AUTO_RESOLVED' ? 'text-emerald-400' : 'text-red-400'}`}>
                      {msg.status === 'AUTO_RESOLVED' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                      <span className="text-xs font-bold uppercase tracking-wider">{msg.status === 'AUTO_RESOLVED' ? 'Auto-Resolved' : 'Handover'}</span>
                    </div>
                    <p className="text-slate-300 leading-relaxed">{msg.text}</p>
                  </div>
                )}
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          <div className="p-4 border-t border-slate-700/50 bg-slate-900/80 backdrop-blur">
            <form onSubmit={handleSend} className="flex gap-3">
              <input
                type="text" value={inputValue} onChange={e => setInputValue(e.target.value)}
                placeholder="e.g. My boiler shows F22 error..."
                className="flex-1 bg-slate-800/50 border border-slate-700/50 rounded-xl px-5 py-3 text-sm focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 text-white placeholder-slate-500 transition-all"
              />
              <button type="submit" disabled={wsStatus !== 'connected'}
                className="bg-gradient-to-r from-blue-500 to-purple-500 hover:from-blue-400 hover:to-purple-400 disabled:opacity-40 disabled:cursor-not-allowed text-white p-3 rounded-xl transition-all shadow-lg shadow-blue-500/25 shrink-0">
                <Send className="w-5 h-5" />
              </button>
            </form>
          </div>
        </div>

        {/* ── Right: Manager Dashboard ── */}
        <div className="flex-1 overflow-y-auto">
          <div className="p-7 space-y-8 max-w-5xl mx-auto">

            {/* ── Metrics Row ── */}
            <div className="grid grid-cols-3 gap-6">
              {/* Pool Card */}
              <div className="bg-gradient-to-br from-slate-800/50 to-slate-900/50 backdrop-blur rounded-2xl p-6 col-span-2 relative overflow-hidden border border-slate-700/50 shadow-xl">
                <div className={`absolute inset-0 bg-gradient-to-br ${poolReady ? 'from-purple-500/20 via-blue-500/10 to-transparent' : 'from-transparent'} to-transparent transition-all`} />
                <div className="relative">
                  <div className="flex items-start justify-between mb-4">
                    <h3 className="text-sm font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                      <Zap className="w-4 h-4 text-purple-400" />
                      Unresolved Pool
                    </h3>
                    <button onClick={handleClearPool} disabled={isClearingPool || poolMetrics.unresolved_count === 0}
                      className="text-slate-500 hover:text-red-400 transition-colors disabled:opacity-30 p-1.5 rounded-lg hover:bg-red-500/10" title="Flush pool">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex items-end gap-4 mb-5">
                    <span className="text-6xl font-black text-white tabular-nums tracking-tight">{poolMetrics.unresolved_count}</span>
                    <div className="mb-2 text-sm text-slate-500 font-medium">
                      <div>{poolMetrics.unique_count} unique</div>
                      {poolMetrics.oldest_entry && <div className="text-xs">since {new Date(poolMetrics.oldest_entry).toLocaleTimeString()}</div>}
                    </div>
                  </div>
                  {poolMetrics.top_patterns.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-5">
                      {poolMetrics.top_patterns.map(p => (
                        <span key={p} className="text-xs px-3 py-1 rounded-full bg-purple-500/20 border border-purple-500/30 text-purple-300 font-mono font-medium">{p}</span>
                      ))}
                    </div>
                  )}
                  <button onClick={handleAnalyze} disabled={isAnalyzing}
                    className={`w-full h-12 bg-gradient-to-r from-purple-600 via-blue-600 to-purple-600 hover:from-purple-500 hover:via-blue-500 hover:to-purple-500 disabled:opacity-50 text-white text-sm font-bold rounded-xl shadow-lg shadow-purple-500/30 transition-all flex items-center justify-center gap-2.5 ${poolReady && !isAnalyzing ? 'ring-2 ring-purple-400/50 ring-offset-2 ring-offset-slate-900 animate-pulse' : ''}`}>
                    {isAnalyzing ? (
                      <><svg className="animate-spin w-5 h-5" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>Running Analysis…</>
                    ) : (
                      <><Zap className="w-5 h-5" />Trigger Intelligent Analysis</>
                    )}
                  </button>
                </div>
              </div>

              {/* Stats card */}
              <div className="bg-gradient-to-br from-slate-800/50 to-slate-900/50 backdrop-blur rounded-2xl p-6 flex flex-col justify-between border border-slate-700/50 shadow-xl">
                <h3 className="text-sm font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                  <Activity className="w-4 h-4 text-blue-400" />
                  Modules
                </h3>
                <div>
                  <div className="text-6xl font-black text-white tabular-nums mb-2 tracking-tight">{activeSkills.length}</div>
                  <div className="text-sm text-slate-500 font-medium">active</div>
                </div>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between items-center"><span className="text-slate-500">Pending</span><span className="text-yellow-400 font-bold bg-yellow-400/10 px-2 py-0.5 rounded-full">{pendingSkills.length}</span></div>
                  <div className="flex justify-between items-center"><span className="text-slate-500">Disabled</span><span className="text-slate-600 font-bold bg-slate-700/50 px-2 py-0.5 rounded-full">{disabledSkills.length}</span></div>
                </div>
              </div>
            </div>

            {/* ── Pending Approvals ── */}
            {pendingSkills.length > 0 && (
              <div>
                <div className="flex items-center gap-3 mb-6">
                  <div className="w-3 h-3 rounded-full bg-yellow-400 animate-pulse shadow-[0_0_12px_rgba(250,204,21,0.6)]" />
                  <h2 className="text-xl font-bold bg-gradient-to-r from-yellow-400 to-orange-400 bg-clip-text text-transparent">Pending AI Skill Proposals</h2>
                  <span className="px-3 py-1 text-xs font-bold bg-gradient-to-r from-yellow-400/20 to-orange-400/20 text-yellow-400 border border-yellow-400/30 rounded-full">{pendingSkills.length}</span>
                </div>
                <div className="space-y-5">
                  {pendingSkills.map(skill => (
                    <div key={skill.skill_id} className="bg-gradient-to-br from-yellow-500/10 via-orange-500/5 to-transparent backdrop-blur rounded-2xl border border-yellow-500/30 overflow-hidden shadow-2xl shadow-yellow-500/10">
                      <div className="p-7">
                        <div className="flex items-start justify-between mb-5">
                          <div className="flex-1">
                            <div className="flex items-center gap-3 mb-2">
                              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-yellow-400 to-orange-500 flex items-center justify-center">
                                <Zap className="w-5 h-5 text-white" />
                              </div>
                              <div>
                                <h3 className="text-xl font-bold text-white">{skill.skill_name}</h3>
                                <code className="text-xs px-2 py-1 rounded bg-slate-800/50 text-slate-400 font-mono">{skill.skill_id}</code>
                              </div>
                            </div>
                          </div>
                          <StatusBadge status={skill.status} />
                        </div>
                        <div className="space-y-4">
                          <div className="bg-slate-900/50 rounded-xl p-5 border border-slate-700/50">
                            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3 flex items-center gap-2">
                              <AlertTriangle className="w-4 h-4" />
                              Issue Description
                            </h4>
                            <p className="text-sm text-slate-300 leading-relaxed">{skill.description}</p>
                          </div>
                          <div className="bg-gradient-to-br from-blue-500/10 to-purple-500/10 rounded-xl p-5 border border-blue-500/30 border-l-4 border-l-blue-500">
                            <h4 className="text-xs font-bold text-blue-400 uppercase tracking-wider mb-3 flex items-center gap-2">
                              <Zap className="w-4 h-4" />
                              AI Generated Response Script
                            </h4>
                            <p className="text-sm text-white leading-relaxed font-medium">{skill.response_script}</p>
                          </div>
                        </div>
                      </div>
                      <div className="px-7 py-5 bg-slate-900/80 backdrop-blur border-t border-slate-700/50 flex items-center justify-between gap-4">
                        <button onClick={() => handleDeleteSkill(skill.skill_id)} disabled={loadingSkillId === skill.skill_id}
                          className="text-slate-500 hover:text-red-400 transition-colors text-sm flex items-center gap-2 px-4 py-2 rounded-lg hover:bg-red-500/10">
                          <Trash2 className="w-4 h-4" /> Reject & Delete
                        </button>
                        <button onClick={() => handleApprove(skill.skill_id)} disabled={loadingSkillId === skill.skill_id}
                          className="bg-gradient-to-r from-emerald-500 to-green-500 hover:from-emerald-400 hover:to-green-400 text-white font-bold py-3 px-8 rounded-xl shadow-xl shadow-emerald-500/25 transition-all hover:scale-105 active:scale-95 flex items-center gap-2.5 text-sm">
                          {loadingSkillId === skill.skill_id ? 'Deploying…' : (<>Approve & Deploy <ArrowRightCircle className="w-5 h-5" /></>)}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ── Active Skills Grid ── */}
            <div>
              <h2 className="text-xl font-bold mb-6 flex items-center gap-2">
                <Activity className="w-5 h-5 text-emerald-400" />
                Production Modules
              </h2>
              {activeSkills.length === 0 ? (
                <div className="bg-slate-800/30 backdrop-blur rounded-2xl p-12 text-center text-slate-500 text-sm border border-slate-700/50">
                  <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-slate-800/50 flex items-center justify-center">
                    <Activity className="w-8 h-8 text-slate-600" />
                  </div>
                  No active skills yet.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-5">
                  {activeSkills.map(s => (
                    <div key={s.skill_id} className="bg-gradient-to-br from-slate-800/50 to-slate-900/50 backdrop-blur p-6 rounded-2xl border border-slate-700/50 hover:border-emerald-500/50 transition-all group relative shadow-lg hover:shadow-emerald-500/10">
                      <div className="flex items-center justify-between mb-4">
                        <h4 className="font-bold text-white group-hover:text-emerald-400 transition-colors text-base pr-2">{s.skill_name}</h4>
                        <StatusBadge status={s.status} />
                      </div>
                      <code className="text-xs text-slate-500 font-mono block mb-3 bg-slate-900/50 px-2 py-1 rounded">{s.skill_id}</code>
                      <p className="text-sm text-slate-400 line-clamp-2 leading-relaxed mb-4">{s.description}</p>
                      <div className="flex gap-3 pt-4 border-t border-slate-700/50 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button onClick={() => handleDisable(s.skill_id)} disabled={loadingSkillId === s.skill_id}
                          className="flex items-center gap-2 text-xs text-slate-500 hover:text-yellow-400 transition-colors px-3 py-2 rounded-lg hover:bg-yellow-400/10">
                          <PauseCircle className="w-4 h-4" /> Disable
                        </button>
                        <button onClick={() => handleDeleteSkill(s.skill_id)} disabled={loadingSkillId === s.skill_id}
                          className="flex items-center gap-2 text-xs text-slate-500 hover:text-red-400 transition-colors px-3 py-2 rounded-lg hover:bg-red-400/10">
                          <Trash2 className="w-4 h-4" /> Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ── Disabled Skills ── */}
            {disabledSkills.length > 0 && (
              <div>
                <h2 className="text-xl font-bold mb-6 text-slate-500 flex items-center gap-2">
                  <PauseCircle className="w-5 h-5" />
                  Disabled Modules
                </h2>
                <div className="grid grid-cols-2 gap-5">
                  {disabledSkills.map(s => (
                    <div key={s.skill_id} className="bg-slate-800/30 backdrop-blur p-6 rounded-2xl border border-slate-700/30 opacity-50 hover:opacity-75 transition-opacity group">
                      <div className="flex items-center justify-between mb-3">
                        <h4 className="font-semibold text-slate-400 text-base">{s.skill_name}</h4>
                        <StatusBadge status={s.status} />
                      </div>
                      <code className="text-xs text-slate-600 font-mono block mb-2 bg-slate-900/30 px-2 py-1 rounded">{s.skill_id}</code>
                      <div className="flex gap-3 mt-3 pt-3 border-t border-slate-700/30 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button onClick={() => handleApprove(s.skill_id)} disabled={loadingSkillId === s.skill_id}
                          className="flex items-center gap-2 text-xs text-slate-500 hover:text-emerald-400 transition-colors px-3 py-2 rounded-lg hover:bg-emerald-400/10">
                          <CheckCircle2 className="w-4 h-4" /> Re-activate
                        </button>
                        <button onClick={() => handleDeleteSkill(s.skill_id)} disabled={loadingSkillId === s.skill_id}
                          className="flex items-center gap-2 text-xs text-slate-500 hover:text-red-400 transition-colors px-3 py-2 rounded-lg hover:bg-red-400/10">
                          <Trash2 className="w-4 h-4" /> Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ── Jobs & Payouts ── */}
            <div>
              <div className="flex items-center justify-between mb-6">
                <h2 className="text-xl font-bold flex items-center gap-2">
                  <DollarSign className="w-5 h-5 text-green-400" />
                  Jobs & Payouts
                </h2>
                <div className="flex items-center gap-3 bg-slate-800/50 px-4 py-2 rounded-full border border-slate-700/50">
                  <span className={`w-2.5 h-2.5 rounded-full ${health?.stripe_connect ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-red-500'}`} />
                  <span className="text-sm text-slate-400 font-medium">Stripe Connect</span>
                </div>
              </div>
              {jobs.length === 0 ? (
                <div className="bg-slate-800/30 backdrop-blur rounded-2xl p-12 text-center text-slate-500 text-sm border border-slate-700/50">
                  <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-slate-800/50 flex items-center justify-center">
                    <DollarSign className="w-8 h-8 text-slate-600" />
                  </div>
                  No jobs yet.
                </div>
              ) : (
                <div className="space-y-4">
                  {jobs.map(job => (
                    <div key={job.job_id} className="bg-gradient-to-br from-slate-800/50 to-slate-900/50 backdrop-blur rounded-xl p-5 border border-slate-700/50 hover:border-slate-600/50 transition-all">
                      <div className="flex items-start justify-between mb-4">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 mb-2">
                            <span className={`text-xs font-bold uppercase tracking-wider px-3 py-1 rounded-full ${
                              job.status === 'COMPLETED' ? 'bg-emerald-400/10 text-emerald-400 border border-emerald-400/30' :
                              job.status === 'ASSIGNED' ? 'bg-blue-400/10 text-blue-400 border border-blue-400/30' :
                              job.status === 'PENDING_PAYMENT' ? 'bg-yellow-400/10 text-yellow-400 border border-yellow-400/30' :
                              'bg-red-400/10 text-red-400 border border-red-400/30'
                            }`}>
                              {job.status.replace('_', ' ')}
                            </span>
                            {job.payout_status === 'PAID' && (
                              <span className="text-xs font-bold uppercase tracking-wider px-3 py-1 rounded-full bg-purple-400/10 text-purple-400 border border-purple-400/30">
                                PAID €{job.payout_amount_eur?.toFixed(2)}
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-slate-300 line-clamp-1 font-medium">{job.tenant_message}</p>
                          <div className="flex items-center gap-3 mt-3 text-xs text-slate-500">
                            <span className="font-medium">{job.specialist_name || 'Unassigned'}</span>
                            <span>·</span>
                            <span className="font-medium text-slate-400">€{job.price_eur.toFixed(2)}</span>
                            <span>·</span>
                            <span>{new Date(job.created_at).toLocaleString()}</span>
                          </div>
                        </div>
                        <div className="flex gap-2 ml-4">
                          {job.status === 'ASSIGNED' && (
                            <button onClick={() => handleCompleteJob(job.job_id)} className="text-xs bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-lg transition-colors font-medium">
                              Complete
                            </button>
                          )}
                          {job.status === 'COMPLETED' && job.payout_status === 'NONE' && (
                            <button onClick={() => handlePayout(job.job_id)} disabled={payouttingJobId === job.job_id}
                              className="flex items-center gap-2 text-xs bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg transition-colors font-medium">
                              <DollarSign className="w-4 h-4" />
                              {payouttingJobId === job.job_id ? 'Processing...' : 'Payout'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ── Specialists ── */}
            <div>
              <h2 className="text-xl font-bold mb-6 flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center">
                  <span className="text-xs font-bold">SP</span>
                </div>
                Specialists
              </h2>
              {specialists.length === 0 ? (
                <div className="bg-slate-800/30 backdrop-blur rounded-2xl p-12 text-center text-slate-500 text-sm border border-slate-700/50">
                  <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-slate-800/50 flex items-center justify-center">
                    <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center">
                      <span className="text-xs font-bold text-white">SP</span>
                    </div>
                  </div>
                  No specialists yet.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-5">
                  {specialists.map(specialist => (
                    <div key={specialist.specialist_id} className="bg-gradient-to-br from-slate-800/50 to-slate-900/50 backdrop-blur p-5 rounded-xl border border-slate-700/50 hover:border-slate-600/50 transition-all">
                      <div className="flex items-start justify-between mb-3">
                        <div>
                          <h4 className="font-bold text-white text-base">{specialist.name}</h4>
                          <p className="text-xs text-slate-500 capitalize font-medium">{specialist.category}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full ${specialist.available ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-slate-500'}`} />
                          {specialist.stripe_account_id ? (
                            <span className="text-xs px-2.5 py-1 rounded-full bg-emerald-400/10 text-emerald-400 border border-emerald-400/30 font-medium">Connected</span>
                          ) : (
                            <span className="text-xs px-2.5 py-1 rounded-full bg-slate-700/50 text-slate-400 border border-slate-600/50 font-medium">Not Connected</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-slate-500 mb-4">
                        <span>{specialist.email}</span>
                        <span>·</span>
                        <span>{specialist.phone}</span>
                      </div>
                      {!specialist.stripe_account_id && (
                        <button onClick={() => handleLinkAccount(specialist.specialist_id)} disabled={linkingAccountId === specialist.specialist_id}
                          className="w-full flex items-center justify-center gap-2 text-xs bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-white px-4 py-2.5 rounded-lg transition-colors font-medium">
                          <Link2 className="w-4 h-4" />
                          {linkingAccountId === specialist.specialist_id ? 'Linking...' : 'Link Stripe Account'}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        </div>
      </div>

      {/* ── Toasts ── */}
      <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-3 items-end">
        {toasts.map(t => <Toast key={t.id} message={t.message} type={t.type} />)}
      </div>
    </div>
  );
}

// ─── New App with Routing ────────────────────────────────────────────────────────

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<OriginalApp />} />
        <Route path="/demo" element={<DemoFlow />} />
      </Routes>
    </BrowserRouter>
  );
}
