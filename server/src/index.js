require('dotenv').config();
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { User, Room, Message } = require('./models');

const SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
const COLORS = ['#4f46e5', '#0891b2', '#059669', '#d97706', '#dc2626', '#9333ea', '#db2777', '#475569'];
const BOT = { name: 'PulseBot', color: '#0f766e' };

const app = express();
app.use(cors());
app.use(express.json());
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const sign = u => jwt.sign({ id: u._id, role: u.role }, SECRET, { expiresIn: '7d' });
const pub = u => ({ id: u._id, name: u.name, email: u.email, role: u.role, color: u.color });
const pubMsg = m => ({ id: m._id, room: String(m.room), userId: m.user ? String(m.user) : null, userName: m.userName, color: m.color, text: m.text, createdAt: m.createdAt });
const pubRoom = r => ({ id: r._id, name: r.name, description: r.description });

const auth = wrap(async (req, res, next) => {
  try {
    const t = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET);
    req.user = await User.findById(t.id);
    if (!req.user) throw 0;
    next();
  } catch { res.status(401).json({ error: 'Please log in' }); }
});

// ---- REST: auth
app.post('/api/auth/register', wrap(async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 6) return res.status(400).json({ error: 'Name, email and a password of 6+ characters are required' });
  if (await User.findOne({ email: email.toLowerCase() })) return res.status(409).json({ error: 'Email already registered' });
  const color = COLORS[Math.floor(Math.random() * COLORS.length)];
  const u = await User.create({ name: name.trim().slice(0, 30), email, passwordHash: await bcrypt.hash(password, 10), role: 'user', color });
  res.status(201).json({ token: sign(u), user: pub(u) });
}));
app.post('/api/auth/login', wrap(async (req, res) => {
  const u = await User.findOne({ email: (req.body.email || '').toLowerCase() });
  if (!u || !(await bcrypt.compare(req.body.password || '', u.passwordHash))) return res.status(401).json({ error: 'Wrong email or password' });
  res.json({ token: sign(u), user: pub(u) });
}));
app.get('/api/me', auth, (req, res) => res.json(pub(req.user)));

// ---- REST: rooms and history
app.get('/api/rooms', auth, wrap(async (req, res) => {
  res.json((await Room.find().sort('createdAt')).map(pubRoom));
}));
app.post('/api/rooms', auth, wrap(async (req, res) => {
  const name = String(req.body.name || '').toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  if (!name) return res.status(400).json({ error: 'Room name is required (letters, numbers, dashes)' });
  if (await Room.findOne({ name })) return res.status(409).json({ error: 'That room already exists' });
  const room = await Room.create({ name, description: String(req.body.description || '').slice(0, 120), createdBy: req.user._id });
  io.emit('room:created', pubRoom(room));
  res.status(201).json(pubRoom(room));
}));
app.delete('/api/rooms/:id', auth, wrap(async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admins only' });
  const room = await Room.findById(req.params.id);
  if (!room) return res.status(404).json({ error: 'Not found' });
  if (room.name === 'general') return res.status(400).json({ error: 'The general room cannot be deleted' });
  await Message.deleteMany({ room: room._id });
  await room.deleteOne();
  io.emit('room:deleted', { id: String(room._id) });
  res.json({ ok: true });
}));
app.get('/api/rooms/:id/messages', auth, wrap(async (req, res) => {
  const q = { room: req.params.id };
  if (req.query.before) q.createdAt = { $lt: new Date(req.query.before) };
  const msgs = await Message.find(q).sort('-createdAt').limit(50);
  res.json(msgs.reverse().map(pubMsg));
}));

// ---- Real time (Socket.IO)
const online = new Map(); // userId -> { user, sockets:Set }
const typing = new Map(); // roomId -> Map(userId -> name)
const emitPresence = () => io.emit('presence', [...online.values()].map(o => ({ id: String(o.user._id), name: o.user.name, color: o.user.color })));
const emitTyping = roomId => io.to('room:' + roomId).emit('typing', { room: roomId, users: [...(typing.get(roomId) || new Map()).entries()].map(([id, name]) => ({ id, name })) });
const setTyping = (roomId, id, name, on) => {
  if (!typing.has(roomId)) typing.set(roomId, new Map());
  const m = typing.get(roomId);
  if (on) m.set(id, name); else m.delete(id);
  emitTyping(roomId);
};

io.use(wrap(async (socket, next) => {
  try {
    const t = jwt.verify(socket.handshake.auth.token || '', SECRET);
    const u = await User.findById(t.id);
    if (!u) throw 0;
    socket.user = u;
    next();
  } catch { next(new Error('unauthorized')); }
}));

async function botReply(room, text) {
  const t = text.replace(/@pulsebot/i, '').trim().toLowerCase();
  let answer = 'Hi! Try "@PulseBot time", "@PulseBot joke" or "@PulseBot help".';
  if (t.startsWith('time')) answer = 'Server time is ' + new Date().toUTCString() + '.';
  else if (t.startsWith('joke')) answer = ['There are 10 kinds of people: those who know binary and those who do not.', 'A SQL query walks into a bar, sees two tables and asks: can I join you?', 'It works on my machine. Ship the machine.'][Math.floor(Math.random() * 3)];
  else if (t.startsWith('help')) answer = 'Commands: time, joke, help. Messages and typing are delivered live over WebSockets.';
  const roomId = String(room._id);
  setTimeout(() => setTyping(roomId, 'bot', BOT.name, true), 300);
  setTimeout(async () => {
    setTyping(roomId, 'bot', BOT.name, false);
    const m = await Message.create({ room: room._id, userName: BOT.name, color: BOT.color, text: answer });
    io.to('room:' + roomId).emit('message', pubMsg(m));
  }, 1800);
}


// ---- WebRTC call signalling (1:1). Media is peer-to-peer; the server only relays offers, answers and ICE candidates.
const calls = new Map();      // callId -> { id, caller:{uid,sid,name,color}, calleeUid, calleeSid, state, timer }
const inCall = new Map();     // uid -> callId
const userSockets = uid => [...((online.get(uid) || { sockets: new Set() }).sockets)];
function endCall(call, reason, exceptSid) {
  if (!call || !calls.has(call.id)) return;
  calls.delete(call.id); clearTimeout(call.timer);
  if (inCall.get(call.caller.uid) === call.id) inCall.delete(call.caller.uid);
  if (inCall.get(call.calleeUid) === call.id) inCall.delete(call.calleeUid);
  const sids = new Set([call.caller.sid, ...(call.calleeSid ? [call.calleeSid] : userSockets(call.calleeUid))]);
  for (const sid of sids) if (sid !== exceptSid) io.to(sid).emit('call:ended', { callId: call.id, reason });
}

io.on('connection', socket => {
  const u = socket.user;
  const uid = String(u._id);
  if (!online.has(uid)) online.set(uid, { user: u, sockets: new Set() });
  online.get(uid).sockets.add(socket.id);
  emitPresence();

  socket.on('room:join', roomId => { socket.join('room:' + roomId); emitTyping(roomId); });
  socket.on('room:leave', roomId => { socket.leave('room:' + roomId); setTyping(roomId, uid, u.name, false); });

  socket.on('typing', ({ room, on }) => {
    if (!socket.rooms.has('room:' + room)) return;
    setTyping(room, uid, u.name, !!on);
  });

  socket.on('message', async ({ room, text }, ack) => {
    try {
      text = String(text || '').trim().slice(0, 1000);
      if (!text || !socket.rooms.has('room:' + room)) return ack && ack({ error: 'Cannot send' });
      const r = await Room.findById(room);
      if (!r) return ack && ack({ error: 'Room not found' });
      const m = await Message.create({ room: r._id, user: u._id, userName: u.name, color: u.color, text });
      setTyping(String(r._id), uid, u.name, false);
      io.to('room:' + r._id).emit('message', pubMsg(m));
      io.emit('activity', { room: String(r._id), by: uid });
      ack && ack({ ok: true });
      if (/@pulsebot/i.test(text)) botReply(r, text);
    } catch (e) { ack && ack({ error: 'Failed to send' }); }
  });



  socket.on('call:invite', ({ to }, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    to = String(to || '');
    if (!to || to === uid) return ack({ error: 'Cannot call this user' });
    if (!online.has(to)) return ack({ error: 'User is offline' });
    if (inCall.has(uid) || inCall.has(to)) return ack({ error: 'Someone is already in a call' });
    const call = { id: Math.random().toString(36).slice(2, 10), caller: { uid, sid: socket.id }, calleeUid: to, calleeSid: null };
    calls.set(call.id, call); inCall.set(uid, call.id); inCall.set(to, call.id);
    call.timer = setTimeout(() => endCall(call, 'no-answer'), 30000);
    for (const sid of userSockets(to)) io.to(sid).emit('call:incoming', { callId: call.id, from: { id: uid, name: u.name, color: u.color } });
    ack({ ok: true, callId: call.id });
  });
  socket.on('call:accept', ({ callId }) => {
    const call = calls.get(callId);
    if (!call || call.calleeUid !== uid || call.calleeSid) return;
    call.calleeSid = socket.id; clearTimeout(call.timer);
    for (const sid of userSockets(uid)) if (sid !== socket.id) io.to(sid).emit('call:ended', { callId, reason: 'answered-elsewhere' });
    io.to(call.caller.sid).emit('call:accepted', { callId });
  });
  socket.on('call:decline', ({ callId }) => {
    const call = calls.get(callId);
    if (call && call.calleeUid === uid && !call.calleeSid) endCall(call, 'declined');
  });
  socket.on('call:signal', ({ callId, data }) => {
    const call = calls.get(callId);
    if (!call || !call.calleeSid) return;
    const target = socket.id === call.caller.sid ? call.calleeSid : socket.id === call.calleeSid ? call.caller.sid : null;
    if (target) io.to(target).emit('call:signal', { callId, data });
  });
  socket.on('call:end', ({ callId }) => {
    const call = calls.get(callId);
    if (!call) return;
    if (socket.id === call.caller.sid || socket.id === call.calleeSid || call.calleeUid === uid) endCall(call, socket.id === call.caller.sid && !call.calleeSid ? 'cancelled' : 'hangup', socket.id);
  });

  socket.on('disconnect', () => {
    for (const c of [...calls.values()]) if (c.caller.sid === socket.id || c.calleeSid === socket.id) endCall(c, 'disconnected', socket.id);
    for (const [roomId, m] of typing) if (m.delete(uid)) emitTyping(roomId);
    const o = online.get(uid);
    if (o) { o.sockets.delete(socket.id); if (!o.sockets.size) online.delete(uid); }
    emitPresence();
  });
});

// ---- Static client
const dist = path.join(__dirname, '../../client/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|socket\.io).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

// ---- Seed + start
async function seed() {
  if (process.env.RESEED) { await Promise.all([User.deleteMany(), Room.deleteMany(), Message.deleteMany()]); }
  if (await User.countDocuments()) return;
  const mk = (name, email, pw, role, color) => User.create({ name, email, passwordHash: bcrypt.hashSync(pw, 10), role, color });
  const [admin, demo, sara, omar] = await Promise.all([
    mk('Admin', process.env.ADMIN_EMAIL || 'admin@chat.local', process.env.ADMIN_PASSWORD || 'admin123', 'admin', COLORS[4]),
    mk('Demo User', 'demo@chat.local', 'demo123', 'user', COLORS[0]),
    mk('Sara', 'sara@chat.local', 'sara123', 'user', COLORS[5]),
    mk('Omar', 'omar@chat.local', 'omar123', 'user', COLORS[2]),
  ]);
  const rooms = await Room.insertMany([
    { name: 'general', description: 'Welcome. Say hi to everyone.', createdBy: admin._id },
    { name: 'dev-talk', description: 'Code, bugs and tools.', createdBy: admin._id },
    { name: 'design', description: 'UI ideas and feedback.', createdBy: admin._id },
    { name: 'random', description: 'Anything else.', createdBy: admin._id },
  ]);
  const t0 = Date.now() - 3600e3;
  const say = (room, u, text, i) => ({ room: room._id, user: u._id, userName: u.name, color: u.color, text, createdAt: new Date(t0 + i * 240e3) });
  await Message.insertMany([
    say(rooms[0], admin, 'Welcome to PulseChat! Open this page in two tabs, log in as different users and chat live.', 0),
    say(rooms[0], sara, 'Hey all. Typing indicators and online status work in real time here.', 1),
    say(rooms[0], omar, 'Try mentioning @PulseBot with "joke" or "time".', 2),
    say(rooms[1], omar, 'Anyone using Socket.IO rooms for chat? Works great with Express 5.', 3),
    say(rooms[1], sara, 'Yes. One socket per user, one Socket.IO room per chat room.', 4),
    say(rooms[2], sara, 'The sidebar uses unread badges so you never miss a message in another room.', 5),
    say(rooms[3], demo, 'Anything goes here.', 6),
  ]);
}

(async () => {
  let uri = process.env.MONGO_URI;
  if (!uri) {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    uri = (await MongoMemoryServer.create()).getUri();
    console.log('No MONGO_URI set: using a temporary in-memory MongoDB (demo only).');
  }
  await mongoose.connect(uri);
  await seed();
  const port = process.env.PORT || 4000;
  server.listen(port, () => console.log('PulseChat running on http://localhost:' + port));
})();
