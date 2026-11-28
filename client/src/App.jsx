import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';
import { api, getToken, setToken } from './api.js';
import Login from './Login.jsx';
import Call from './Call.jsx';

const fmtTime = d => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtDay = d => new Date(d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const initials = n => (n || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
const Avatar = ({ name, color, size = 32 }) => <div className="avatar" style={{ background: color, width: size, height: size, fontSize: size * 0.4 }}>{initials(name)}</div>;

export default function App() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!getToken()) return setReady(true);
    api('/me').then(setUser).catch(() => setToken(null)).finally(() => setReady(true));
  }, []);

  if (!ready) return <div className="center muted">Loading...</div>;
  if (!user) return <Login onAuth={setUser} />;
  return <Chat user={user} onLogout={() => { setToken(null); setUser(null); }} />;
}

function Chat({ user, onLogout }) {
  const [rooms, setRooms] = useState([]);
  const [active, setActive] = useState(null);
  const [messages, setMessages] = useState([]);
  const [people, setPeople] = useState([]);
  const [typers, setTypers] = useState([]);
  const [unread, setUnread] = useState({});
  const [connected, setConnected] = useState(false);
  const [text, setText] = useState('');
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newRoom, setNewRoom] = useState('');
  const [err, setErr] = useState('');
  const socketRef = useRef(null);
  const callApi = useRef({});
  const [notice, setNotice] = useState('');
  const activeRef = useRef(null);
  const bottom = useRef(null);
  const typingTimer = useRef(null);
  const isTyping = useRef(false);

  activeRef.current = active;

  const loadRooms = useCallback(async () => {
    const r = await api('/rooms'); setRooms(r); return r;
  }, []);

  // socket lifecycle
  useEffect(() => {
    const s = io({ auth: { token: getToken() } });
    socketRef.current = s;
    s.on('connect', () => { setConnected(true); if (activeRef.current) s.emit('room:join', activeRef.current.id); });
    s.on('disconnect', () => setConnected(false));
    s.on('connect_error', e => { if (e.message === 'unauthorized') onLogout(); });
    s.on('presence', setPeople);
    s.on('typing', ({ room, users }) => {
      if (activeRef.current && room === activeRef.current.id) setTypers(users.filter(u => u.id !== user.id));
    });
    s.on('message', m => {
      if (activeRef.current && m.room === activeRef.current.id) setMessages(prev => (prev.some(x => x.id === m.id) ? prev : [...prev, m]));
    });
    s.on('activity', ({ room, by }) => {
      if (by !== user.id && (!activeRef.current || room !== activeRef.current.id)) setUnread(u => ({ ...u, [room]: (u[room] || 0) + 1 }));
    });
    s.on('room:created', r => setRooms(prev => (prev.some(x => x.id === r.id) ? prev : [...prev, r])));
    s.on('room:deleted', ({ id }) => {
      setRooms(prev => prev.filter(r => r.id !== id));
      if (activeRef.current && activeRef.current.id === id) setActive(null);
    });
    loadRooms().then(r => setActive(r.find(x => x.name === 'general') || r[0] || null));
    return () => s.disconnect();
  }, []); // eslint-disable-line

  // switch room
  useEffect(() => {
    const s = socketRef.current;
    if (!active || !s) return;
    setMessages([]); setTypers([]); setUnread(u => ({ ...u, [active.id]: 0 }));
    s.emit('room:join', active.id);
    api(`/rooms/${active.id}/messages`).then(setMessages).catch(() => {});
    return () => s.emit('room:leave', active.id);
  }, [active && active.id]); // eslint-disable-line

  useEffect(() => { bottom.current && bottom.current.scrollIntoView({ behavior: 'smooth' }); }, [messages.length, typers.length]);

  function setTyping(on) {
    if (isTyping.current === on) return;
    isTyping.current = on;
    socketRef.current.emit('typing', { room: active.id, on });
  }
  function onType(e) {
    setText(e.target.value);
    setTyping(e.target.value.length > 0);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), 2000);
  }
  function send(e) {
    e.preventDefault();
    const t = text.trim();
    if (!t || !active) return;
    clearTimeout(typingTimer.current);
    isTyping.current = false;
    socketRef.current.emit('message', { room: active.id, text: t }, res => { if (res && res.error) setErr(res.error); });
    setText('');
  }
  async function createRoom(e) {
    e.preventDefault(); setErr('');
    try {
      const r = await api('/rooms', { method: 'POST', body: { name: newRoom } });
      setRooms(prev => (prev.some(x => x.id === r.id) ? prev : [...prev, r]));
      setNewRoom(''); setAdding(false); setActive(r);
    } catch (e2) { setErr(e2.message); }
  }
  async function delRoom() {
    if (!confirm(`Delete #${active.name} and all its messages?`)) return;
    try { await api('/rooms/' + active.id, { method: 'DELETE' }); } catch (e) { setErr(e.message); }
  }

  const typingLabel = typers.length === 0 ? '' : typers.length === 1 ? `${typers[0].name} is typing` : typers.length === 2 ? `${typers[0].name} and ${typers[1].name} are typing` : 'Several people are typing';

  return (
    <div className="app">
      <aside className={'side' + (menu ? ' open' : '')}>
        <div className="side-head">
          <div className="logo"><span className="dot" />PulseChat</div>
          <span className={'status ' + (connected ? 'on' : 'off')}>{connected ? 'Live' : 'Offline'}</span>
        </div>
        <div className="section">
          <span>Rooms</span>
          <button className="icon" title="New room" onClick={() => setAdding(!adding)}>+</button>
        </div>
        {adding && (
          <form className="newroom" onSubmit={createRoom}>
            <input autoFocus placeholder="room-name" value={newRoom} onChange={e => setNewRoom(e.target.value)} maxLength={24} />
            <button className="primary small">Add</button>
          </form>
        )}
        <nav className="rooms">
          {rooms.map(r => (
            <button key={r.id} className={'room' + (active && active.id === r.id ? ' active' : '')} onClick={() => { setActive(r); setMenu(false); }}>
              <span># {r.name}</span>
              {unread[r.id] > 0 && <span className="badge">{unread[r.id]}</span>}
            </button>
          ))}
        </nav>
        <div className="section"><span>Online ({people.length})</span></div>
        <ul className="people">
          {people.map(p => (
            <li key={p.id}><Avatar name={p.name} color={p.color} size={24} /><span>{p.name}{p.id === user.id ? ' (you)' : ''}</span>{p.id !== user.id && <button className="icon callbtn" title={'Video call ' + p.name} aria-label={'Video call ' + p.name} onClick={() => { setMenu(false); callApi.current.start(p); }}>&#128249;</button>}<i className="pip" /></li>
          ))}
        </ul>
        <div className="me">
          <Avatar name={user.name} color={user.color} />
          <div className="me-info"><b>{user.name}</b><span className="muted small">{user.role}</span></div>
          <button className="link" onClick={onLogout}>Log out</button>
        </div>
      </aside>
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}

      <main className="main">
        <header className="top">
          <button className="icon burger" onClick={() => setMenu(true)} aria-label="Rooms">☰</button>
          {active ? (<div className="top-info"><b># {active.name}</b><span className="muted small">{active.description}</span></div>) : <b>Pick a room</b>}
          {active && user.role === 'admin' && active.name !== 'general' && <button className="link danger" onClick={delRoom}>Delete room</button>}
        </header>
        {err && <div className="error bar" onClick={() => setErr('')}>{err}</div>}
        {notice && <div className="notice bar" onClick={() => setNotice('')}>{notice}</div>}
        <div className="feed">
          {messages.map((m, i) => {
            const mine = m.userId === user.id;
            const prev = messages[i - 1];
            const newDay = !prev || fmtDay(prev.createdAt) !== fmtDay(m.createdAt);
            const grouped = prev && !newDay && prev.userName === m.userName && new Date(m.createdAt) - new Date(prev.createdAt) < 120000;
            return (
              <div key={m.id}>
                {newDay && <div className="day"><span>{fmtDay(m.createdAt)}</span></div>}
                <div className={'msg' + (mine ? ' mine' : '') + (grouped ? ' grouped' : '')}>
                  {!mine && (grouped ? <div style={{ width: 32 }} /> : <Avatar name={m.userName} color={m.color} />)}
                  <div className="bubble-wrap">
                    {!grouped && <div className="meta"><b>{mine ? 'You' : m.userName}</b> <span>{fmtTime(m.createdAt)}</span></div>}
                    <div className="bubble">{m.text}</div>
                  </div>
                </div>
              </div>
            );
          })}
          {messages.length === 0 && active && <div className="empty muted">No messages yet. Say something.</div>}
          <div ref={bottom} />
        </div>
        <div className="typing">{typingLabel && <><span className="dots"><i /><i /><i /></span>{typingLabel}</>}</div>
        <form className="composer" onSubmit={send}>
          <input value={text} onChange={onType} placeholder={active ? `Message #${active.name}  (try @PulseBot joke)` : 'Pick a room'} disabled={!active} maxLength={1000} />
          <button className="primary" disabled={!text.trim() || !connected}>Send</button>
        </form>
      </main>
      <Call socketRef={socketRef} connected={connected} apiRef={callApi} onNotice={n => { setNotice(n); setTimeout(() => setNotice(''), 4000); }} />
    </div>
  );
}
