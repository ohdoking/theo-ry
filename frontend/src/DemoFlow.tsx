import { useState, useEffect, useRef, type FormEvent } from 'react';
import { Send, ArrowRightCircle, CheckCircle2, Bot, Shield } from 'lucide-react';

const API = 'http://localhost:8000';
const DEMO_SPEED = Number(import.meta.env.VITE_DEMO_SPEED) || 0.2;

// ─── Types ────────────────────────────────────────────────────────────────────

interface ConversationSession {
  session_id: string;
  user_id: string;
  status: 'ACTIVE' | 'SOLVED';
  phase: 'THEORY' | 'ADMIN';
  repetition_count: number;
  created_at: string;
  updated_at: string;
}

interface ConversationMessage {
  id: number;
  session_id: string;
  sender: 'user' | 'theory' | 'admin';
  message: string;
  phase: 'THEORY' | 'ADMIN';
  created_at: string;
}

// ─── Demo Flow Component ─────────────────────────────────────────────────────

export default function DemoFlow() {
  const [currentSession, setCurrentSession] = useState<ConversationSession | null>(null);
  const [allMessages, setAllMessages] = useState<ConversationMessage[]>([]);
  const [theoryInput, setTheoryInput] = useState('');
  const [adminInput, setAdminInput] = useState('');
  const [theoryWs, setTheoryWs] = useState<WebSocket | null>(null);
  const [adminWs, setAdminWs] = useState<WebSocket | null>(null);
  const [theoryWsStatus, setTheoryWsStatus] = useState<'connected' | 'disconnected'>('disconnected');
  const [adminWsStatus, setAdminWsStatus] = useState<'connected' | 'disconnected'>('disconnected');
  const [showPatternSuggestion, setShowPatternSuggestion] = useState(false);
  const [totalSolved, setTotalSolved] = useState(0);
  const [isAutoDemo, setIsAutoDemo] = useState(false);
  const [isCreatingSkill, setIsCreatingSkill] = useState(false);
  const [showSkillCreated, setShowSkillCreated] = useState(false);
  const [createdSkillName, setCreatedSkillName] = useState('');
  const [showStripePopup, setShowStripePopup] = useState(false);
  const [stripePaymentStatus, setStripePaymentStatus] = useState<'idle' | 'processing' | 'success'>('idle');

  const theoryEndRef = useRef<HTMLDivElement>(null);
  const adminEndRef = useRef<HTMLDivElement>(null);

  // ── Start new session ─────────────────────────────────────────────────────────

  const startNewSession = async () => {
    try {
      const res = await fetch(`${API}/api/v1/conversations/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: 'demo_user' }),
      });
      const data = await res.json();
      setCurrentSession(data.session);
      setAllMessages([]);
      setShowPatternSuggestion(false);
      setTotalSolved(data.total_solved);
      return data.session;
    } catch (error) {
      console.error('Failed to start session:', error);
      return null;
    }
  };

  // ── WebSocket connections ─────────────────────────────────────────────────────

  useEffect(() => {
    // Theory WebSocket
    let theorySocket: WebSocket;
    let theoryRetryTimer: ReturnType<typeof setTimeout>;

    const connectTheory = () => {
      theorySocket = new WebSocket('ws://localhost:8000/ws/theory');
      theorySocket.onopen = () => {
        setTheoryWsStatus('connected');
        setTheoryWs(theorySocket);
      };
      theorySocket.onclose = () => {
        setTheoryWsStatus('disconnected');
        setTheoryWs(null);
        theoryRetryTimer = setTimeout(connectTheory, 3000);
      };
      theorySocket.onmessage = (e) => {
        // Response messages are not displayed in chat (handled by demo flow)
      };
    };
    connectTheory();

    // Admin WebSocket
    let adminSocket: WebSocket;
    let adminRetryTimer: ReturnType<typeof setTimeout>;

    const connectAdmin = () => {
      adminSocket = new WebSocket('ws://localhost:8000/ws/admin');
      adminSocket.onopen = () => {
        setAdminWsStatus('connected');
        setAdminWs(adminSocket);
      };
      adminSocket.onclose = () => {
        setAdminWsStatus('disconnected');
        setAdminWs(null);
        adminRetryTimer = setTimeout(connectAdmin, 3000);
      };
      adminSocket.onmessage = (e) => {
        // Log messages are not displayed in chat
      };
    };
    connectAdmin();

    return () => {
      clearTimeout(theoryRetryTimer);
      clearTimeout(adminRetryTimer);
      theorySocket?.close();
      adminSocket?.close();
    };
  }, []);

  // ── Scroll to bottom ───────────────────────────────────────────────────────────

  useEffect(() => {
    theoryEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [allMessages]);

  useEffect(() => {
    adminEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [allMessages]);

  // ── Send Theory message ─────────────────────────────────────────────────────────

  const handleTheorySend = (e: FormEvent) => {
    e.preventDefault();
    if (!theoryInput.trim() || !theoryWs || theoryWsStatus !== 'connected' || !currentSession) return;

    // Add user message
    const userMsg: ConversationMessage = {
      id: Date.now(),
      session_id: currentSession.session_id,
      sender: 'user',
      message: theoryInput.trim(),
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    };
    setAllMessages(p => [...p, userMsg]);

    // Send to WebSocket
    theoryWs.send(theoryInput.trim());

    // Save to DB
    fetch(`${API}/api/v1/conversations/${currentSession.session_id}/messages?sender=user&message=${encodeURIComponent(theoryInput.trim())}&phase=THEORY`, {
      method: 'POST',
    });

    setTheoryInput('');
  };

  // ── Send Admin message ─────────────────────────────────────────────────────────

  const handleAdminSend = (e: FormEvent) => {
    e.preventDefault();
    if (!adminInput.trim() || !adminWs || adminWsStatus !== 'connected' || !currentSession) return;

    // Add admin message
    const adminMsg: ConversationMessage = {
      id: Date.now(),
      session_id: currentSession.session_id,
      sender: 'admin',
      message: adminInput.trim(),
      phase: 'ADMIN',
      created_at: new Date().toISOString(),
    };
    setAllMessages(p => [...p, adminMsg]);

    // Send to WebSocket
    adminWs.send(adminInput.trim());

    // Save to DB
    fetch(`${API}/api/v1/conversations/${currentSession.session_id}/messages?sender=admin&message=${encodeURIComponent(adminInput.trim())}&phase=ADMIN`, {
      method: 'POST',
    });

    setAdminInput('');
  };

  // ── Handover to Admin ─────────────────────────────────────────────────────────

  const handleHandover = async () => {
    if (!currentSession) return;
    try {
      await fetch(`${API}/api/v1/conversations/${currentSession.session_id}/handover`, {
        method: 'POST',
      });
      const updated = await fetch(`${API}/api/v1/conversations/${currentSession.session_id}`);
      const session = await updated.json();
      setCurrentSession(session);
    } catch (error) {
      console.error('Handover failed:', error);
    }
  };

  // ── Mark as Solved ─────────────────────────────────────────────────────────────

  const handleSolve = async () => {
    if (!currentSession) return;
    try {
      const res = await fetch(`${API}/api/v1/conversations/${currentSession.session_id}/solve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: currentSession.session_id, solution_summary: 'Problem solved by admin' }),
      });
      const data = await res.json();
      setCurrentSession(data.session);
      setTotalSolved(data.total_solved);

      if (data.ready_for_analysis) {
        setShowPatternSuggestion(true);
      }
    } catch (error) {
      console.error('Solve failed:', error);
    }
  };

  // ── Analyze Pattern & Create Skill ───────────────────────────────────────────────

  const handleCreateSkill = async () => {
    setIsCreatingSkill(true);
    try {
      const res = await fetch(`${API}/api/v1/conversations/analyze-pattern`, {
        method: 'POST',
      });
      const data = await res.json();
      if (res.ok) {
        setShowPatternSuggestion(false);
        setCreatedSkillName(data.skill.skill_name);
        setShowSkillCreated(true);
        await sleep(3000);
        setShowSkillCreated(false);
        // Run After Using Solution skill demo
        await runAfterSkillDemo();
      } else {
        alert(data.detail || 'Pattern analysis failed');
      }
    } catch (error) {
      console.error('Pattern analysis failed:', error);
      alert('Failed to analyze pattern. Make sure the backend is running.');
    } finally {
      setIsCreatingSkill(false);
    }
  };

  // ── Auto Demo ───────────────────────────────────────────────────────────────────

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms * DEMO_SPEED));

  const typeMessage = async (text: string, setInput: (val: string) => void) => {
    for (let i = 0; i <= text.length; i++) {
      setInput(text.slice(0, i));
      await sleep(30);
    }
  };

  const runAfterSkillDemo = async () => {
    setIsAutoDemo(true);

    // Start new session
    const session = await startNewSession();
    if (!session) {
      console.error('Failed to start session');
      setIsAutoDemo(false);
      return;
    }
    await sleep(1000);

    // 1. Theory greeting
    const theoryGreeting = "Guten Tag! I am your autonomous property coordinator. How can I optimize your living space today?";
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'theory',
      message: theoryGreeting,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryGreeting)}&phase=THEORY`, { method: 'POST' });
    await sleep(2000);

    // 2. User reports problem
    const userProblem = "Hey, my heating unit is completely dead. The control panel is blinking an error code and the apartment is freezing.";
    await typeMessage(userProblem, setTheoryInput);
    await sleep(500);
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'user',
      message: userProblem,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    if (theoryWs && theoryWsStatus === 'connected') {
      theoryWs.send(userProblem);
    }
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userProblem)}&phase=THEORY`, { method: 'POST' });
    setTheoryInput('');
    await sleep(2000);

    // 3. Theory directly diagnoses (no handover)
    const theoryDiagnostic = "Understood. Let's isolate the issue. Could you check the display panel on your boiler casing? Is it flashing 'F.22', or is the pressure gauge needle dropping below 1.0 bar?";
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'theory',
      message: theoryDiagnostic,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryDiagnostic)}&phase=THEORY`, { method: 'POST' });
    await sleep(2000);

    // 4. User responds with error details
    const userResponse = "It says F.22, and the needle is sitting all the way down at zero.";
    await typeMessage(userResponse, setTheoryInput);
    await sleep(500);
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'user',
      message: userResponse,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    if (theoryWs && theoryWsStatus === 'connected') {
      theoryWs.send(userResponse);
    }
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userResponse)}&phase=THEORY`, { method: 'POST' });
    setTheoryInput('');
    await sleep(2000);

    // 5. Theory diagnostic result
    const theoryDiagnosticResult = "Diagnostic locked: Vaillant Boiler Low Pressure Fault. System bypass initiated. One moment while I secure an emergency technician dispatch from our verified network...";
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'theory',
      message: theoryDiagnosticResult,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryDiagnosticResult)}&phase=THEORY`, { method: 'POST' });
    await sleep(3000); // System Interval: 3-Second Processing Latency

    // 6. Theory dispatch offer
    const theoryDispatch = "I have reserved an emergency slot with 'Berlin Heating Alliance'. Senior Technician Marcus can arrive today at 16:30. Would you like to confirm this dispatch?";
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'theory',
      message: theoryDispatch,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryDispatch)}&phase=THEORY`, { method: 'POST' });
    await sleep(2000);

    // 7. User confirms dispatch
    const userConfirm = "Yes, please! Send him over as soon as possible.";
    await typeMessage(userConfirm, setTheoryInput);
    await sleep(500);
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'user',
      message: userConfirm,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    if (theoryWs && theoryWsStatus === 'connected') {
      theoryWs.send(userConfirm);
    }
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userConfirm)}&phase=THEORY`, { method: 'POST' });
    setTheoryInput('');
    await sleep(2000);

    // 8. Theory payment request
    const theoryPayment = "Perfect. The localized repair, diagnostics, and material call-out fee is capped at €89.00. Please authorize the escrow vault using our secure Stripe Connect gateway below: [STRIPE_PAYMENT]";
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'theory',
      message: theoryPayment,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryPayment)}&phase=THEORY`, { method: 'POST' });
    await sleep(2000);

    // Show Stripe popup
    setShowStripePopup(true);
    await sleep(4000);
    setShowStripePopup(false);

    // 9. User completes payment
    const userPayment = "(Completes Stripe checkout successfully)";
    await typeMessage(userPayment, setTheoryInput);
    await sleep(500);
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'user',
      message: userPayment,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    if (theoryWs && theoryWsStatus === 'connected') {
      theoryWs.send(userPayment);
    }
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userPayment)}&phase=THEORY`, { method: 'POST' });
    setTheoryInput('');
    await sleep(2000);

    // 10. Theory final confirmation
    const theoryFinal = "Payment verified. €89.00 held in secure platform escrow. Marcus is en route and tracking to your location for 16:30. A breakdown of your 20% platform retention and contractor payout ledger has been logged. Thank you!";
    setAllMessages(p => [...p, {
      id: Date.now(),
      session_id: session.session_id,
      sender: 'theory',
      message: theoryFinal,
      phase: 'THEORY',
      created_at: new Date().toISOString(),
    }]);
    await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryFinal)}&phase=THEORY`, { method: 'POST' });
    await sleep(2000);

    // 11. Mark as solved
    await fetch(`${API}/api/v1/conversations/${session.session_id}/solve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: session.session_id, solution_summary: 'Problem solved by Theory using new skill' }),
    });
    const solveData = await (await fetch(`${API}/api/v1/conversations/${session.session_id}`)).json();
    setCurrentSession(solveData);
    setTotalSolved(solveData.repetition_count);

    setIsAutoDemo(false);
  };

  const runAutoDemo = async () => {
    setIsAutoDemo(true);
    
    // Reset DB before starting auto demo
    await fetch(`${API}/api/v1/conversations/reset`, { method: 'POST' });
    setTotalSolved(0);
    setCurrentSession(null);
    setAllMessages([]);
    await sleep(1000);

    for (let i = 0; i < 3; i++) {
      // Start new session and get the session object
      const session = await startNewSession();
      if (!session) {
        console.error('Failed to start session');
        continue;
      }
      await sleep(1000);

      // 1. Theory greeting
      const theoryGreeting = "Guten Tag! I am your autonomous property coordinator. How can I optimize your living space today?";
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'theory',
        message: theoryGreeting,
        phase: 'THEORY',
        created_at: new Date().toISOString(),
      }]);
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryGreeting)}&phase=THEORY`, { method: 'POST' });
      await sleep(2000);

      // 2. User reports problem
      const userProblem = "Hey, my heating unit is completely dead. The control panel is blinking an error code and the apartment is freezing.";
      await typeMessage(userProblem, setTheoryInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'user',
        message: userProblem,
        phase: 'THEORY',
        created_at: new Date().toISOString(),
      }]);
      if (theoryWs && theoryWsStatus === 'connected') {
        theoryWs.send(userProblem);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userProblem)}&phase=THEORY`, { method: 'POST' });
      setTheoryInput('');
      await sleep(2000);

      // 3. Theory says it will connect to human expert
      const theoryHandoverMsg = "I'll connect to Human expert.";
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'theory',
        message: theoryHandoverMsg,
        phase: 'THEORY',
        created_at: new Date().toISOString(),
      }]);
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=theory&message=${encodeURIComponent(theoryHandoverMsg)}&phase=THEORY`, { method: 'POST' });
      await sleep(1500);

      // 4. Handover to Admin
      await fetch(`${API}/api/v1/conversations/${session.session_id}/handover`, { method: 'POST' });
      const updated = await fetch(`${API}/api/v1/conversations/${session.session_id}`);
      const updatedSession = await updated.json();
      setCurrentSession(updatedSession);
      await sleep(1500);

      // 5. Admin diagnostic question
      const adminDiagnostic = "Understood. Let's isolate the issue. Could you check the display panel on your boiler casing? Is it flashing 'F.22', or is the pressure gauge needle dropping below 1.0 bar?";
      await typeMessage(adminDiagnostic, setAdminInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'admin',
        message: adminDiagnostic,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (adminWs && adminWsStatus === 'connected') {
        adminWs.send(adminDiagnostic);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=admin&message=${encodeURIComponent(adminDiagnostic)}&phase=ADMIN`, { method: 'POST' });
      setAdminInput('');
      await sleep(2000);

      // 6. User responds with error details
      const userResponse = "It says F.22, and the needle is sitting all the way down at zero.";
      await typeMessage(userResponse, setTheoryInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'user',
        message: userResponse,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (theoryWs && theoryWsStatus === 'connected') {
        theoryWs.send(userResponse);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userResponse)}&phase=ADMIN`, { method: 'POST' });
      setTheoryInput('');
      await sleep(2000);

      // 7. Admin diagnostic result
      const adminDiagnosticResult = "Diagnostic locked: Vaillant Boiler Low Pressure Fault. System bypass initiated. One moment while I secure an emergency technician dispatch from our verified network...";
      await typeMessage(adminDiagnosticResult, setAdminInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'admin',
        message: adminDiagnosticResult,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (adminWs && adminWsStatus === 'connected') {
        adminWs.send(adminDiagnosticResult);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=admin&message=${encodeURIComponent(adminDiagnosticResult)}&phase=ADMIN`, { method: 'POST' });
      setAdminInput('');
      await sleep(3000); // System Interval: 3-Second Processing Latency

      // 8. Admin dispatch offer
      const adminDispatch = "I have reserved an emergency slot with 'Berlin Heating Alliance'. Senior Technician Marcus can arrive today at 16:30. Would you like to confirm this dispatch?";
      await typeMessage(adminDispatch, setAdminInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'admin',
        message: adminDispatch,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (adminWs && adminWsStatus === 'connected') {
        adminWs.send(adminDispatch);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=admin&message=${encodeURIComponent(adminDispatch)}&phase=ADMIN`, { method: 'POST' });
      setAdminInput('');
      await sleep(2000);

      // 9. User confirms dispatch
      const userConfirm = "Yes, please! Send him over as soon as possible.";
      await typeMessage(userConfirm, setTheoryInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'user',
        message: userConfirm,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (theoryWs && theoryWsStatus === 'connected') {
        theoryWs.send(userConfirm);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userConfirm)}&phase=ADMIN`, { method: 'POST' });
      setTheoryInput('');
      await sleep(2000);

      // 10. Admin payment request
      const adminPayment = "Perfect. The localized repair, diagnostics, and material call-out fee is capped at €89.00. Please authorize the escrow vault using our secure Stripe Connect gateway below: [STRIPE_PAYMENT]";
      await typeMessage(adminPayment, setAdminInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'admin',
        message: adminPayment,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (adminWs && adminWsStatus === 'connected') {
        adminWs.send(adminPayment);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=admin&message=${encodeURIComponent(adminPayment)}&phase=ADMIN`, { method: 'POST' });
      setAdminInput('');
      await sleep(2000);

      // Show Stripe popup
      setShowStripePopup(true);
      await sleep(4000);
      setShowStripePopup(false);

      // 11. User completes payment
      const userPayment = "(Completes Stripe checkout successfully)";
      await typeMessage(userPayment, setTheoryInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'user',
        message: userPayment,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (theoryWs && theoryWsStatus === 'connected') {
        theoryWs.send(userPayment);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=user&message=${encodeURIComponent(userPayment)}&phase=ADMIN`, { method: 'POST' });
      setTheoryInput('');
      await sleep(2000);

      // 12. Admin final confirmation
      const adminFinal = "Payment verified. €89.00 held in secure platform escrow. Marcus is en route and tracking to your location for 16:30. A breakdown of your 20% platform retention and contractor payout ledger has been logged. Thank you!";
      await typeMessage(adminFinal, setAdminInput);
      await sleep(500);
      setAllMessages(p => [...p, {
        id: Date.now(),
        session_id: session.session_id,
        sender: 'admin',
        message: adminFinal,
        phase: 'ADMIN',
        created_at: new Date().toISOString(),
      }]);
      if (adminWs && adminWsStatus === 'connected') {
        adminWs.send(adminFinal);
      }
      await fetch(`${API}/api/v1/conversations/${session.session_id}/messages?sender=admin&message=${encodeURIComponent(adminFinal)}&phase=ADMIN`, { method: 'POST' });
      setAdminInput('');
      await sleep(2000);

      // 13. Mark as solved
      await fetch(`${API}/api/v1/conversations/${session.session_id}/solve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: session.session_id, solution_summary: 'Problem solved by admin' }),
      });
      const solveData = await (await fetch(`${API}/api/v1/conversations/${session.session_id}`)).json();
      setCurrentSession(solveData);
      setTotalSolved(solveData.total_solved);

      if (solveData.ready_for_analysis) {
        setShowPatternSuggestion(true);
      }
      await sleep(2000);
    }

    setIsAutoDemo(false);
  };

  // ── Render ─────────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white font-sans">

      {/* ── Header ── */}
      <header className="bg-slate-900/80 backdrop-blur-xl border-b border-slate-700/50 px-8 py-4 flex items-center justify-between shrink-0 z-20">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 via-purple-500 to-pink-500 flex items-center justify-center font-black text-sm shadow-lg shadow-purple-500/30">
            AI
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight leading-none bg-gradient-to-r from-blue-400 to-purple-400 bg-clip-text text-transparent">
              Demo Flow
            </h1>
            <p className="text-xs text-slate-400 mt-1 font-medium">
              Theory → Admin Handover → Pattern Learning
            </p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-sm text-slate-400">
            Solved Sessions: <span className="text-emerald-400 font-bold">{totalSolved}</span>/3
          </div>
          <button
            onClick={startNewSession}
            disabled={isAutoDemo}
            className="bg-gradient-to-r from-blue-500 to-purple-500 hover:from-blue-400 hover:to-purple-400 disabled:opacity-50 text-white px-4 py-2 rounded-xl text-sm font-medium transition-all shadow-lg shadow-blue-500/25"
          >
            New Session
          </button>
          <button
            onClick={runAutoDemo}
            disabled={isAutoDemo}
            className="bg-gradient-to-r from-emerald-500 to-green-500 hover:from-emerald-400 hover:to-green-400 disabled:opacity-50 text-white px-4 py-2 rounded-xl text-sm font-medium transition-all shadow-lg shadow-emerald-500/25"
          >
            {isAutoDemo ? 'Running Auto Demo...' : 'Auto Demo'}
          </button>
        </div>
      </header>

      {/* ── Main Content ── */}
      <div className="flex flex-1 overflow-hidden">
        {!currentSession ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="w-20 h-20 mx-auto mb-6 rounded-2xl bg-gradient-to-br from-blue-500/20 to-purple-500/20 flex items-center justify-center">
                <Bot className="w-10 h-10 text-blue-400" />
              </div>
              <h2 className="text-2xl font-bold text-white mb-2">Start Demo Flow</h2>
              <p className="text-slate-400 mb-6">Click "New Session" to begin the conversation</p>
              <button
                onClick={startNewSession}
                className="bg-gradient-to-r from-blue-500 to-purple-500 hover:from-blue-400 hover:to-purple-400 text-white px-6 py-3 rounded-xl font-medium transition-all shadow-lg shadow-blue-500/25"
              >
                Start New Session
              </button>
              <button
                onClick={async () => {
                  await fetch(`${API}/api/v1/conversations/reset`, { method: 'POST' });
                  setTotalSolved(0);
                  setCurrentSession(null);
                  setAllMessages([]);
                }}
                className="bg-slate-700 hover:bg-slate-600 text-white px-4 py-3 rounded-xl font-medium transition-all"
              >
                Reset DB
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* ── Theory Chat ── */}
            <div className="w-1/2 flex flex-col border-r border-slate-700/50 bg-slate-900/50 backdrop-blur">
              <div className="px-6 py-4 border-b border-slate-700/50 bg-gradient-to-r from-blue-500/10 to-purple-500/10 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Bot className="w-5 h-5 text-blue-400" />
                  <h2 className="text-sm font-bold text-blue-400 uppercase tracking-wider">Theory Chat</h2>
                  <span className={`w-2 h-2 rounded-full ${theoryWsStatus === 'connected' ? 'bg-emerald-400' : 'bg-red-500'} animate-pulse`} />
                </div>
                {currentSession.phase === 'THEORY' && (
                  <button
                    onClick={handleHandover}
                    className="bg-gradient-to-r from-orange-500 to-red-500 hover:from-orange-400 hover:to-red-400 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition-all shadow-lg shadow-orange-500/25 flex items-center gap-2"
                  >
                    <ArrowRightCircle className="w-3 h-3" />
                    Handover to Admin
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
                {allMessages.length === 0 && (
                  <div className="flex-1 flex items-center justify-center">
                    <p className="text-slate-500 text-sm">Start a conversation...</p>
                  </div>
                )}
                {allMessages.map((msg) => (
                  <div key={msg.id} className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                    {msg.sender === 'user' && (
                      <div className="bg-gradient-to-br from-blue-500 to-blue-600 text-white rounded-2xl rounded-tr-sm px-5 py-3 max-w-[85%] text-sm shadow-lg shadow-blue-500/25 font-medium">
                        {msg.message}
                      </div>
                    )}
                    {msg.sender === 'theory' && (
                      <div className="bg-gradient-to-br from-purple-900/30 to-purple-800/20 border border-purple-500/30 rounded-2xl rounded-tl-sm px-5 py-4 max-w-[85%] text-sm shadow-lg">
                        <div className="flex items-center gap-2 mb-2 text-purple-400">
                          <Bot className="w-4 h-4" />
                          <span className="text-xs font-bold uppercase tracking-wider">Theory</span>
                        </div>
                        <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">{msg.message.replace('[STRIPE_PAYMENT]', '')}</p>
                        {msg.message.includes('[STRIPE_PAYMENT]') && (
                          <button
                            onClick={() => setShowStripePopup(true)}
                            className="mt-4 w-full bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-400 hover:to-purple-500 text-white rounded-xl p-4 shadow-lg cursor-pointer transition-all flex items-center gap-3"
                          >
                            <div className="w-10 h-10 bg-white/20 rounded-lg flex items-center justify-center">
                              <span className="text-xl">💳</span>
                            </div>
                            <div className="flex-1 text-left">
                              <div className="font-bold text-sm">Pay with Stripe</div>
                              <div className="text-xs text-white/80">€89.00 - Secure escrow payment</div>
                            </div>
                            <div className="text-xs bg-white/20 px-2 py-1 rounded">Secure</div>
                          </button>
                        )}
                      </div>
                    )}
                    {msg.sender === 'admin' && (
                      <div className="bg-gradient-to-br from-emerald-900/30 to-emerald-800/20 border border-emerald-500/30 rounded-2xl rounded-tl-sm px-5 py-4 max-w-[85%] text-sm shadow-lg">
                        <div className="flex items-center gap-2 mb-2 text-emerald-400">
                          <Shield className="w-4 h-4" />
                          <span className="text-xs font-bold uppercase tracking-wider">Admin</span>
                        </div>
                        <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">{msg.message.replace('[STRIPE_PAYMENT]', '')}</p>
                        {msg.message.includes('[STRIPE_PAYMENT]') && (
                          <button
                            onClick={() => setShowStripePopup(true)}
                            className="mt-4 w-full bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-400 hover:to-purple-500 text-white rounded-xl p-4 shadow-lg cursor-pointer transition-all flex items-center gap-3"
                          >
                            <div className="w-10 h-10 bg-white/20 rounded-lg flex items-center justify-center">
                              <span className="text-xl">💳</span>
                            </div>
                            <div className="flex-1 text-left">
                              <div className="font-bold text-sm">Pay with Stripe</div>
                              <div className="text-xs text-white/80">€89.00 - Secure escrow payment</div>
                            </div>
                            <div className="text-xs bg-white/20 px-2 py-1 rounded">Secure</div>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                <div ref={theoryEndRef} />
              </div>

              <div className="p-4 border-t border-slate-700/50 bg-slate-900/80 backdrop-blur">
                <form onSubmit={handleTheorySend} className="flex gap-3">
                  <input
                    type="text"
                    value={theoryInput}
                    onChange={e => setTheoryInput(e.target.value)}
                    placeholder="Type your message..."
                    disabled={currentSession.phase !== 'THEORY'}
                    className="flex-1 bg-slate-800/50 border border-slate-700/50 rounded-xl px-5 py-3 text-sm focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 text-white placeholder-slate-500 transition-all disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={theoryWsStatus !== 'connected' || currentSession.phase !== 'THEORY'}
                    className="bg-gradient-to-r from-blue-500 to-purple-500 hover:from-blue-400 hover:to-purple-400 disabled:opacity-40 disabled:cursor-not-allowed text-white p-3 rounded-xl transition-all shadow-lg shadow-blue-500/25 shrink-0"
                  >
                    <Send className="w-5 h-5" />
                  </button>
                </form>
              </div>
            </div>

            {/* ── Admin Chat ── */}
            <div className={`w-1/2 flex flex-col ${currentSession.phase === 'ADMIN' ? 'bg-slate-900/50 backdrop-blur' : 'bg-slate-900/30 backdrop-blur opacity-50'} transition-all duration-500`}>
              <div className="px-6 py-4 border-b border-slate-700/50 bg-gradient-to-r from-orange-500/10 to-red-500/10 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Shield className="w-5 h-5 text-orange-400" />
                  <h2 className="text-sm font-bold text-orange-400 uppercase tracking-wider">Admin Chat</h2>
                  <span className={`w-2 h-2 rounded-full ${adminWsStatus === 'connected' ? 'bg-emerald-400' : 'bg-red-500'} animate-pulse`} />
                </div>
                {currentSession.phase === 'ADMIN' && (
                  <button
                    onClick={handleSolve}
                    className="bg-gradient-to-r from-emerald-500 to-green-500 hover:from-emerald-400 hover:to-green-400 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition-all shadow-lg shadow-emerald-500/25 flex items-center gap-2"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    Mark as Solved
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4">
                {allMessages.length === 0 && (
                  <div className="flex-1 flex items-center justify-center">
                    <p className="text-slate-500 text-sm">
                      {currentSession.phase === 'THEORY' ? 'Wait for handover...' : 'Help the user solve their problem...'}
                    </p>
                  </div>
                )}
                {allMessages.map((msg) => (
                  <div key={msg.id} className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                    {msg.sender === 'user' && (
                      <div className="bg-gradient-to-br from-orange-500 to-orange-600 text-white rounded-2xl rounded-tr-sm px-5 py-3 max-w-[85%] text-sm shadow-lg shadow-orange-500/25 font-medium">
                        {msg.message}
                      </div>
                    )}
                    {msg.sender === 'theory' && (
                      <div className="bg-gradient-to-br from-purple-900/30 to-purple-800/20 border border-purple-500/30 rounded-2xl rounded-tl-sm px-5 py-4 max-w-[85%] text-sm shadow-lg">
                        <div className="flex items-center gap-2 mb-2 text-purple-400">
                          <Bot className="w-4 h-4" />
                          <span className="text-xs font-bold uppercase tracking-wider">Theory</span>
                        </div>
                        <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">{msg.message.replace('[STRIPE_PAYMENT]', '')}</p>
                        {msg.message.includes('[STRIPE_PAYMENT]') && (
                          <button
                            onClick={() => setShowStripePopup(true)}
                            className="mt-4 w-full bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-400 hover:to-purple-500 text-white rounded-xl p-4 shadow-lg cursor-pointer transition-all flex items-center gap-3"
                          >
                            <div className="w-10 h-10 bg-white/20 rounded-lg flex items-center justify-center">
                              <span className="text-xl">💳</span>
                            </div>
                            <div className="flex-1 text-left">
                              <div className="font-bold text-sm">Pay with Stripe</div>
                              <div className="text-xs text-white/80">€89.00 - Secure escrow payment</div>
                            </div>
                            <div className="text-xs bg-white/20 px-2 py-1 rounded">Secure</div>
                          </button>
                        )}
                      </div>
                    )}
                    {msg.sender === 'admin' && (
                      <div className="bg-gradient-to-br from-emerald-900/30 to-emerald-800/20 border border-emerald-500/30 rounded-2xl rounded-tl-sm px-5 py-4 max-w-[85%] text-sm shadow-lg">
                        <div className="flex items-center gap-2 mb-2 text-emerald-400">
                          <Shield className="w-4 h-4" />
                          <span className="text-xs font-bold uppercase tracking-wider">Admin</span>
                        </div>
                        <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">{msg.message.replace('[STRIPE_PAYMENT]', '')}</p>
                        {msg.message.includes('[STRIPE_PAYMENT]') && (
                          <button
                            onClick={() => setShowStripePopup(true)}
                            className="mt-4 w-full bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-400 hover:to-purple-500 text-white rounded-xl p-4 shadow-lg cursor-pointer transition-all flex items-center gap-3"
                          >
                            <div className="w-10 h-10 bg-white/20 rounded-lg flex items-center justify-center">
                              <span className="text-xl">💳</span>
                            </div>
                            <div className="flex-1 text-left">
                              <div className="font-bold text-sm">Pay with Stripe</div>
                              <div className="text-xs text-white/80">€89.00 - Secure escrow payment</div>
                            </div>
                            <div className="text-xs bg-white/20 px-2 py-1 rounded">Secure</div>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                <div ref={adminEndRef} />
              </div>

              <div className="p-4 border-t border-slate-700/50 bg-slate-900/80 backdrop-blur">
                <form onSubmit={handleAdminSend} className="flex gap-3">
                  <input
                    type="text"
                    value={adminInput}
                    onChange={e => setAdminInput(e.target.value)}
                    placeholder="Type your response as admin..."
                    disabled={currentSession.phase !== 'ADMIN'}
                    className="flex-1 bg-slate-800/50 border border-slate-700/50 rounded-xl px-5 py-3 text-sm focus:outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 text-white placeholder-slate-500 transition-all disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={adminWsStatus !== 'connected' || currentSession.phase !== 'ADMIN'}
                    className="bg-gradient-to-r from-orange-500 to-red-500 hover:from-orange-400 hover:to-red-400 disabled:opacity-40 disabled:cursor-not-allowed text-white p-3 rounded-xl transition-all shadow-lg shadow-orange-500/25 shrink-0"
                  >
                    <Send className="w-5 h-5" />
                  </button>
                </form>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ── Pattern Suggestion Modal ── */}
      {showPatternSuggestion && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50">
          <div className="bg-slate-900 border border-slate-700/50 rounded-2xl p-8 max-w-lg w-full mx-4 shadow-2xl">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-500 to-pink-500 flex items-center justify-center">
                <Bot className="w-6 h-6 text-white" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-white">Pattern Detected!</h3>
                <p className="text-sm text-slate-400">3 similar conversations solved</p>
              </div>
            </div>
            <div className="bg-slate-800/50 rounded-xl p-5 mb-6 border border-slate-700/50">
              <p className="text-slate-300 text-sm leading-relaxed">
                I've noticed a pattern in how these problems are being solved. 
                Should I create a solution skill based on this pattern so Theory can handle similar issues automatically in the future?
              </p>
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => setShowPatternSuggestion(false)}
                className="flex-1 bg-slate-700 hover:bg-slate-600 text-white px-4 py-3 rounded-xl font-medium transition-all"
              >
                Not Now
              </button>
              <button
                onClick={handleCreateSkill}
                disabled={isCreatingSkill}
                className="flex-1 bg-gradient-to-r from-purple-500 to-pink-500 hover:from-purple-400 hover:to-pink-400 disabled:opacity-50 text-white px-4 py-3 rounded-xl font-medium transition-all shadow-lg shadow-purple-500/25"
              >
                {isCreatingSkill ? 'Creating Skill...' : 'Create Skill'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Skill Created Modal ── */}
      {showSkillCreated && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50">
          <div className="bg-slate-900 border border-slate-700/50 rounded-2xl p-8 max-w-lg w-full mx-4 shadow-2xl">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-emerald-500 to-green-500 flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6 text-white" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-white">Skill Created!</h3>
                <p className="text-sm text-slate-400">New solution skill added to Theory</p>
              </div>
            </div>
            <div className="bg-slate-800/50 rounded-xl p-5 mb-6 border border-slate-700/50">
              <div className="flex items-center gap-2 mb-3">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-500 to-green-500 flex items-center justify-center">
                  <Bot className="w-4 h-4 text-white" />
                </div>
                <span className="text-emerald-400 font-bold">{createdSkillName}</span>
              </div>
              <p className="text-slate-300 text-sm leading-relaxed">
                Theory can now automatically handle similar boiler F22 error issues without handover to human admin.
                Watch as Theory solves the next problem autonomously!
              </p>
            </div>
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 mb-6">
              <p className="text-emerald-400 text-sm font-medium text-center">
                Starting autonomous demo...
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── Stripe Payment Popup Modal ── */}
      {showStripePopup && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50">
          <div className="bg-white rounded-2xl max-w-md w-full mx-4 shadow-2xl overflow-hidden">
            {/* Header */}
            <div className="bg-gradient-to-r from-indigo-600 to-purple-600 p-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-white/20 rounded-lg flex items-center justify-center">
                    <span className="text-2xl">💳</span>
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-white">Stripe Checkout</h3>
                    <p className="text-xs text-white/80">Secure payment</p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    setShowStripePopup(false);
                    setStripePaymentStatus('idle');
                  }}
                  className="w-8 h-8 bg-white/20 rounded-lg flex items-center justify-center hover:bg-white/30 transition-all"
                >
                  <span className="text-white text-xl">×</span>
                </button>
              </div>
            </div>

            {/* Content */}
            <div className="p-6">
              {stripePaymentStatus === 'idle' && (
                <>
                  <div className="bg-slate-50 rounded-xl p-4 mb-6">
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-slate-600 text-sm">Service Fee</span>
                      <span className="text-slate-900 font-bold">€89.00</span>
                    </div>
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-slate-600 text-sm">Platform Fee (20%)</span>
                      <span className="text-slate-900 font-bold">€17.80</span>
                    </div>
                    <div className="border-t border-slate-200 my-3"></div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-900 font-bold">Total</span>
                      <span className="text-indigo-600 font-bold text-xl">€89.00</span>
                    </div>
                  </div>

                  <div className="bg-indigo-50 rounded-xl p-4 mb-6">
                    <div className="flex items-center gap-2 mb-2">
                      <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse"></div>
                      <span className="text-indigo-900 text-sm font-medium">Payment held in secure escrow</span>
                    </div>
                    <p className="text-indigo-700 text-xs">
                      Funds will be released to the technician after service completion
                    </p>
                  </div>

                  <button
                    onClick={() => {
                      setStripePaymentStatus('processing');
                      setTimeout(() => {
                        setStripePaymentStatus('success');
                        setTimeout(() => {
                          setShowStripePopup(false);
                          setStripePaymentStatus('idle');
                        }, 2000);
                      }, 2000);
                    }}
                    className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white rounded-xl p-4 font-bold transition-all shadow-lg"
                  >
                    Pay €89.00
                  </button>

                  <div className="flex items-center justify-center gap-2 mt-4">
                    <div className="flex gap-1">
                      <div className="w-8 h-5 bg-slate-200 rounded"></div>
                      <div className="w-8 h-5 bg-slate-200 rounded"></div>
                      <div className="w-8 h-5 bg-slate-200 rounded"></div>
                    </div>
                    <span className="text-slate-500 text-xs">Powered by Stripe</span>
                  </div>
                </>
              )}

              {stripePaymentStatus === 'processing' && (
                <div className="flex flex-col items-center justify-center py-12">
                  <div className="w-16 h-16 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mb-4"></div>
                  <p className="text-slate-600 font-medium">Processing payment...</p>
                </div>
              )}

              {stripePaymentStatus === 'success' && (
                <div className="flex flex-col items-center justify-center py-12">
                  <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center mb-4">
                    <CheckCircle2 className="w-8 h-8 text-emerald-600" />
                  </div>
                  <p className="text-slate-900 font-bold text-lg mb-2">Payment Successful!</p>
                  <p className="text-slate-600 text-sm text-center">€89.00 held in secure escrow</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
