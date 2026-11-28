# PulseChat (real-time MERN chat)

A real-time group chat built with MongoDB, Express, React (Vite) and Node, with Socket.IO for live messaging and WebRTC for 1:1 video calls. Messages, typing indicators, online status, unread badges and new rooms all update instantly for everyone, with no page refresh.

![Chat](screenshots/03-typing-indicator-desktop.png)
![Video call](screenshots/11-video-call-desktop.png)

## Features
- Chat rooms: join any room, create new ones (live for all users), admins can delete rooms
- Live messages over WebSockets, saved to MongoDB, last 50 loaded when you open a room
- "X is typing" indicator, online users list, connection status
- Unread badges for rooms you are not looking at
- PulseBot: mention `@PulseBot joke`, `time` or `help` and it answers (with its own typing indicator)
- JWT auth for REST and the socket handshake, bcrypt password hashes, roles (`user`, `admin`; registration always creates a `user`)
- 1:1 video calls (WebRTC): click the camera icon next to anyone in the Online list. The other person gets an accept or decline prompt, then a peer-to-peer video and audio call with mute, camera off and hang up
- Responsive: sidebar becomes a drawer on phones

## Demo logins
| Account | Email | Password |
|---|---|---|
| User | demo@chat.local | demo123 |
| User | sara@chat.local | sara123 |
| Admin | admin@chat.local | admin123 |

Open the app in two browser windows as different users to see the real-time behaviour.

## Run
Requires Node 20+.
```
cd server && cp .env.example .env && npm install
cd ../client && npm install && npm run build
cd ../server && npm start        # open http://localhost:4000
```
- With `MONGO_URI` set to a real MongoDB, data persists. With it unset, a temporary in-memory MongoDB is used (demo only, data lost on restart).
- First start seeds users, rooms and a few messages. `npm run seed` in `server` resets everything.
- Dev mode: `npm start` in server, `npm run dev` in client (http://localhost:5173, proxies `/api` and `/socket.io`).
- Change `JWT_SECRET` and the admin password before any real use.

## How the real time part works
- `server/src/index.js` authenticates each socket with the JWT in the handshake, then puts it in a Socket.IO room per chat room (`room:join`).
- `message` events are saved to MongoDB, then broadcast to that room. `typing` events keep a per-room map of who is typing. `presence` is broadcast when sockets connect or disconnect (one user with many tabs counts once).
- The client (`client/src/App.jsx`) keeps one socket per tab and updates React state from the events.

## How the video call works
- Media (camera and microphone) flows directly between the two browsers over WebRTC (`RTCPeerConnection`), with Google's public STUN servers for NAT discovery. No TURN server is configured, so a call can fail between two strict corporate or mobile networks.
- The server never touches the media. It only relays signalling over the existing authenticated Socket.IO connection: `call:invite`, `call:incoming`, `call:accept`, `call:decline`, `call:signal` (SDP offer, answer and ICE candidates) and `call:end`. It also stops a user being in two calls and ends a ringing call after 30 seconds.
- Client code is in `client/src/Call.jsx`. Browsers need HTTPS (or localhost) to allow camera access; Render serves HTTPS.

## API
`POST /api/auth/register`, `POST /api/auth/login`, `GET /api/me`, `GET /api/rooms`, `POST /api/rooms`, `DELETE /api/rooms/:id` (admin), `GET /api/rooms/:id/messages?before=`.
Socket events: `room:join`, `room:leave`, `message`, `typing`, `presence`, `room:created`, `room:deleted`, `call:invite`, `call:incoming`, `call:accept`, `call:decline`, `call:signal`, `call:end`, `call:accepted`, `call:ended`.

## Live demo
Open it here: https://pulsechat-1neh.onrender.com (free tier: the first load after 15 minutes idle takes about 30 to 60 seconds). The demo runs on an in-memory MongoDB that reseeds on every start, so data resets when the service restarts. The repo includes a `render.yaml` for one-click deploy.
