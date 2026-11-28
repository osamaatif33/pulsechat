import { useEffect, useRef, useState } from 'react';

// 1:1 WebRTC video call. Media goes peer to peer; the existing Socket.IO connection only carries
// the signalling (invite / accept / decline / offer / answer / ICE candidates / hang-up).
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
const REASONS = { declined: 'Call declined', 'no-answer': 'No answer', cancelled: 'Call cancelled', hangup: 'Call ended', disconnected: 'Call dropped', 'answered-elsewhere': '' };

export default function Call({ socketRef, connected, apiRef, onNotice }) {
  const [call, setCall] = useState(null); // { id, peer, dir, status }
  const [local, setLocal] = useState(null);
  const [remote, setRemote] = useState(null);
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const pcRef = useRef(null), localRef = useRef(null), callRef = useRef(null), queue = useRef([]);
  const lv = useRef(null), rv = useRef(null);

  callRef.current = call;

  function cleanup() {
    if (pcRef.current) { pcRef.current.close(); pcRef.current = null; }
    if (localRef.current) { localRef.current.getTracks().forEach(t => t.stop()); localRef.current = null; }
    queue.current = [];
    setLocal(null); setRemote(null); setMuted(false); setCamOff(false); setCall(null);
  }
  async function getMedia() {
    try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); }
    catch { onNotice('Could not access the camera or microphone. Check the browser permission.'); return null; }
  }
  function makePc(callId) {
    const pc = new RTCPeerConnection(ICE);
    pcRef.current = pc;
    localRef.current.getTracks().forEach(t => pc.addTrack(t, localRef.current));
    pc.onicecandidate = e => { if (e.candidate) socketRef.current.emit('call:signal', { callId, data: { candidate: e.candidate } }); };
    pc.ontrack = e => setRemote(e.streams[0]);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') setCall(c => c && { ...c, status: 'live' });
      if (pc.connectionState === 'failed') hangup();
    };
    return pc;
  }
  async function start(peer) {
    if (callRef.current) return;
    const stream = await getMedia(); if (!stream) return;
    localRef.current = stream; setLocal(stream);
    socketRef.current.emit('call:invite', { to: peer.id }, res => {
      if (!res || res.error) { onNotice((res && res.error) || 'Call failed'); cleanup(); return; }
      setCall({ id: res.callId, peer, dir: 'out', status: 'ringing' });
    });
  }
  async function accept() {
    const c = callRef.current; if (!c) return;
    const stream = await getMedia();
    if (!stream) { socketRef.current.emit('call:decline', { callId: c.id }); cleanup(); return; }
    localRef.current = stream; setLocal(stream);
    makePc(c.id);
    setCall({ ...c, status: 'connecting' });
    socketRef.current.emit('call:accept', { callId: c.id });
  }
  function decline() { const c = callRef.current; if (c) socketRef.current.emit('call:decline', { callId: c.id }); cleanup(); }
  function hangup() { const c = callRef.current; if (c) socketRef.current.emit('call:end', { callId: c.id }); cleanup(); }
  function toggleMic() { const t = localRef.current && localRef.current.getAudioTracks()[0]; if (t) { t.enabled = !t.enabled; setMuted(!t.enabled); } }
  function toggleCam() { const t = localRef.current && localRef.current.getVideoTracks()[0]; if (t) { t.enabled = !t.enabled; setCamOff(!t.enabled); } }

  apiRef.current = { start, busy: !!call };

  useEffect(() => {
    const s = socketRef.current; if (!s || !connected) return;
    const onIncoming = ({ callId, from }) => {
      if (callRef.current) { s.emit('call:decline', { callId }); return; }
      setCall({ id: callId, peer: from, dir: 'in', status: 'ringing' });
    };
    const onAccepted = async ({ callId }) => {
      const c = callRef.current; if (!c || c.id !== callId) return;
      setCall({ ...c, status: 'connecting' });
      const pc = makePc(callId);
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
      s.emit('call:signal', { callId, data: { sdp: pc.localDescription } });
    };
    const onSignal = async ({ callId, data }) => {
      const c = callRef.current, pc = pcRef.current;
      if (!c || c.id !== callId || !pc) return;
      try {
        if (data.sdp) {
          await pc.setRemoteDescription(data.sdp);
          for (const cand of queue.current) await pc.addIceCandidate(cand);
          queue.current = [];
          if (data.sdp.type === 'offer') {
            const answer = await pc.createAnswer(); await pc.setLocalDescription(answer);
            s.emit('call:signal', { callId, data: { sdp: pc.localDescription } });
          }
        } else if (data.candidate) {
          if (pc.remoteDescription) await pc.addIceCandidate(data.candidate); else queue.current.push(data.candidate);
        }
      } catch (e) { console.error('signal error', e); }
    };
    const onEnded = ({ callId, reason }) => {
      const c = callRef.current; if (!c || c.id !== callId) return;
      if (REASONS[reason]) onNotice(REASONS[reason]);
      cleanup();
    };
    s.on('call:incoming', onIncoming); s.on('call:accepted', onAccepted); s.on('call:signal', onSignal); s.on('call:ended', onEnded);
    return () => { s.off('call:incoming', onIncoming); s.off('call:accepted', onAccepted); s.off('call:signal', onSignal); s.off('call:ended', onEnded); };
  }, [connected]); // eslint-disable-line

  useEffect(() => { if (lv.current) lv.current.srcObject = local; }, [local, call]);
  useEffect(() => { if (rv.current) rv.current.srcObject = remote; }, [remote, call]);
  useEffect(() => () => { cleanup(); }, []); // eslint-disable-line

  if (!call) return null;
  const label = call.status === 'live' ? 'In call' : call.status === 'connecting' ? 'Connecting...' : call.dir === 'out' ? 'Ringing...' : 'Incoming video call';

  if (call.dir === 'in' && call.status === 'ringing') {
    return (
      <div className="call-ring" role="dialog" aria-label="Incoming call">
        <div className="call-ring-card">
          <div className="avatar" style={{ background: call.peer.color, width: 64, height: 64, fontSize: 24 }}>{(call.peer.name || '?').slice(0, 2).toUpperCase()}</div>
          <b>{call.peer.name}</b><span className="muted">{label}</span>
          <div className="call-btns">
            <button className="call-btn red" onClick={decline}>Decline</button>
            <button className="call-btn green" onClick={accept}>Accept</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="call-screen" role="dialog" aria-label="Video call">
      <div className="call-top"><b>{call.peer.name}</b><span>{label}</span></div>
      <video ref={rv} className="call-remote" autoPlay playsInline data-testid="remote-video" />
      {!remote && <div className="call-wait"><div className="avatar" style={{ background: call.peer.color, width: 88, height: 88, fontSize: 32 }}>{(call.peer.name || '?').slice(0, 2).toUpperCase()}</div></div>}
      <video ref={lv} className="call-local" autoPlay playsInline muted data-testid="local-video" />
      <div className="call-btns bar">
        <button className={'call-btn' + (muted ? ' off' : '')} onClick={toggleMic}>{muted ? 'Unmute' : 'Mute'}</button>
        <button className={'call-btn' + (camOff ? ' off' : '')} onClick={toggleCam}>{camOff ? 'Camera on' : 'Camera off'}</button>
        <button className="call-btn red" onClick={hangup}>{call.status === 'ringing' ? 'Cancel' : 'Hang up'}</button>
      </div>
    </div>
  );
}
