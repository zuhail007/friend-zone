const path = require('path');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const nodemailer = require('nodemailer');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');
const db = require('./db');

db.ensureDefaultAdmin();

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

const isProduction = process.env.NODE_ENV === 'production';
const uploadDir = path.join(__dirname, 'public', 'uploads');
const smtpHost = process.env.SMTP_HOST;
const smtpPort = Number(process.env.SMTP_PORT || 587);
const smtpUser = process.env.SMTP_USER;
const smtpPass = process.env.SMTP_PASS;
const mailFrom = process.env.MAIL_FROM || smtpUser;

const mailTransport =
  smtpHost && smtpUser && smtpPass
    ? nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        auth: {
          user: smtpUser,
          pass: smtpPass
        }
      })
    : null;

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}_${safeName}`);
  }
});

const imageUpload = multer({
  storage,
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Only images are allowed.'));
    }
    return cb(null, true);
  }
});

const pendingVerifications = new Map();
const onlineUserConnections = new Map();

function logSmtpStartupStatus() {
  const missingVars = [];
  if (!smtpHost) missingVars.push('SMTP_HOST');
  if (!process.env.SMTP_PORT) missingVars.push('SMTP_PORT');
  if (!smtpUser) missingVars.push('SMTP_USER');
  if (!smtpPass) missingVars.push('SMTP_PASS');
  if (!mailFrom) missingVars.push('MAIL_FROM');

  if (!mailTransport) {
    console.warn(
      `[startup][email] SMTP is not configured. Missing: ${missingVars.join(', ')}. ` +
        'Email verification cannot send codes until SMTP is configured.'
    );
    return;
  }

  mailTransport
    .verify()
    .then(() => {
      console.log('[startup][email] SMTP connection verified. Email verification is ready.');
    })
    .catch((error) => {
      console.warn(
        `[startup][email] SMTP appears configured but verification failed: ${error.message}`
      );
    });
}

async function sendVerificationEmail(email, code) {
  if (!mailTransport || !mailFrom) {
    throw new Error('EMAIL_NOT_CONFIGURED');
  }

  await mailTransport.sendMail({
    from: mailFrom,
    to: email,
    subject: 'Friend Circle Verification Code',
    text: `Your Friend Circle verification code is: ${code}. This code expires in 10 minutes.`,
    html: `<p>Your Friend Circle verification code is:</p><h2>${code}</h2><p>This code expires in 10 minutes.</p>`
  });
}

function validPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 10 &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password) &&
    /[0-9]/.test(password) &&
    /[^A-Za-z0-9]/.test(password)
  );
}

function sanitizeProfile(body) {
  return {
    displayName: (body.display_name || '').trim(),
    hobbies: (body.hobbies || '').trim(),
    favoriteFilm: (body.favorite_film || '').trim(),
    favoriteFood: (body.favorite_food || '').trim(),
    favoriteMusic: (body.favorite_music || '').trim(),
    birthday: (body.birthday || '').trim(),
    bio: (body.bio || '').trim()
  };
}

function createVerificationCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getUserMap() {
  const map = new Map();
  db.listUsers().forEach((user) => map.set(user.id, user));
  return map;
}

function buildPrivateSessionsForUser(userId, userMap) {
  const allPrivateMessages = db.listAllPrivateMessages();
  const sessionMap = new Map();

  allPrivateMessages.forEach((message) => {
    if (message.sender_id !== userId && message.receiver_id !== userId) {
      return;
    }

    const otherUserId = message.sender_id === userId ? message.receiver_id : message.sender_id;
    if (!otherUserId || !userMap.has(otherUserId)) {
      return;
    }

    if (!sessionMap.has(otherUserId)) {
      const otherUser = userMap.get(otherUserId);
      sessionMap.set(otherUserId, {
        other_user_id: otherUserId,
        other_user_name: otherUser.display_name || otherUser.email,
        other_user_email: otherUser.email,
        last_message: message.content,
        last_message_at: message.created_at,
        last_sender_id: message.sender_id,
        message_count: 1,
        unread_count: message.receiver_id === userId && !message.seen_at ? 1 : 0
      });
      return;
    }

    const session = sessionMap.get(otherUserId);
    session.message_count += 1;
    if (message.receiver_id === userId && !message.seen_at) {
      session.unread_count += 1;
    }
  });

  return [...sessionMap.values()].sort((a, b) =>
    b.last_message_at.localeCompare(a.last_message_at)
  );
}

function buildAllPrivateSessionsForAdmin(userMap) {
  const sessions = new Map();

  db.listAllPrivateMessages().forEach((message) => {
    const left = Math.min(message.sender_id, message.receiver_id);
    const right = Math.max(message.sender_id, message.receiver_id);
    const key = `${left}:${right}`;

    if (!sessions.has(key)) {
      const leftUser = userMap.get(left);
      const rightUser = userMap.get(right);
      sessions.set(key, {
        session_key: key,
        user_a_name: leftUser?.display_name || leftUser?.email || `User ${left}`,
        user_a_email: leftUser?.email || 'unknown',
        user_b_name: rightUser?.display_name || rightUser?.email || `User ${right}`,
        user_b_email: rightUser?.email || 'unknown',
        message_count: 0,
        last_message: '',
        last_message_at: message.created_at
      });
    }

    const session = sessions.get(key);
    session.message_count += 1;
    if (message.created_at >= session.last_message_at) {
      session.last_message = message.content;
      session.last_message_at = message.created_at;
    }
  });

  return [...sessions.values()].sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
}

function onlineUserIdsList() {
  return [...onlineUserConnections.entries()]
    .filter(([, connectionCount]) => connectionCount > 0)
    .map(([userId]) => Number(userId));
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);

app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(helmet({
  crossOriginEmbedderPolicy: false
}));

const sessionMiddleware = session({
  name: 'friend.sid',
  secret: process.env.SESSION_SECRET || 'friend-group-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    maxAge: 1000 * 60 * 60 * 12
  }
});

app.use(sessionMiddleware);

io.use((socket, next) => {
  sessionMiddleware(socket.request, {}, next);
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many attempts. Please wait and try again.'
});

const messageLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Messaging too fast. Slow down a bit.'
});

function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== 'admin') {
    return res.status(403).send('Admin access only.');
  }
  return next();
}

app.get('/', (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  return res.redirect('/home');
});

app.get('/register', (req, res) => {
  return res.render('register', {
    title: 'Register',
    error: null,
    values: {
      email: '',
      display_name: '',
      hobbies: '',
      favorite_film: '',
      favorite_food: '',
      favorite_music: '',
      birthday: '',
      bio: ''
    }
  });
});

app.post('/register', authLimiter, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const profile = sanitizeProfile(req.body);

  if (!db.isEmail(email)) {
    return res.status(400).render('register', {
      title: 'Register',
      error: 'Please enter a valid email address.',
      values: { ...req.body, email }
    });
  }

  if (!validPassword(password)) {
    return res.status(400).render('register', {
      title: 'Register',
      error: 'Password must be at least 10 characters and include upper, lower, number, and symbol.',
      values: { ...req.body, email }
    });
  }

  if (!profile.displayName) {
    return res.status(400).render('register', {
      title: 'Register',
      error: 'Display name is required.',
      values: { ...req.body, email }
    });
  }

  if (db.findUserByEmail(email)) {
    return res.status(400).render('register', {
      title: 'Register',
      error: 'This email is already registered.',
      values: { ...req.body, email }
    });
  }

  const code = createVerificationCode();
  const codeHash = crypto.createHash('sha256').update(code).digest('hex');

  pendingVerifications.set(email, {
    email,
    passwordHash: bcrypt.hashSync(password, 12),
    profile,
    codeHash,
    expiresAt: Date.now() + 10 * 60 * 1000
  });

  try {
    await sendVerificationEmail(email, code);
  } catch (error) {
    pendingVerifications.delete(email);
    const message =
      error.message === 'EMAIL_NOT_CONFIGURED'
        ? 'Email service is not configured on the server. Ask admin to set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and MAIL_FROM.'
        : 'Could not send verification email. Please try again.';

    return res.status(500).render('register', {
      title: 'Register',
      error: message,
      values: { ...req.body, email }
    });
  }

  return res.render('verify-email', {
    title: 'Verify Email',
    email,
    error: null,
    info: 'We sent a 6-digit verification code to your email.'
  });
});

app.get('/verify-email', (req, res) => {
  const email = String(req.query.email || '').trim().toLowerCase();
  if (!email) {
    return res.redirect('/register');
  }
  return res.render('verify-email', {
    title: 'Verify Email',
    email,
    error: null,
    info: null
  });
});

app.post('/verify-email', authLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const pending = pendingVerifications.get(email);

  if (!pending || Date.now() > pending.expiresAt) {
    pendingVerifications.delete(email);
    return res.status(400).render('verify-email', {
      title: 'Verify Email',
      email,
      error: 'Verification expired. Please register again.',
      info: null
    });
  }

  const codeHash = crypto.createHash('sha256').update(code).digest('hex');
  if (codeHash !== pending.codeHash) {
    return res.status(400).render('verify-email', {
      title: 'Verify Email',
      email,
      error: 'Verification code is not correct.',
      info: null
    });
  }

  try {
    const user = db.createUser({
      email,
      passwordHash: pending.passwordHash,
      role: 'user',
      displayName: pending.profile.displayName,
      hobbies: pending.profile.hobbies,
      favoriteFilm: pending.profile.favoriteFilm,
      favoriteFood: pending.profile.favoriteFood,
      favoriteMusic: pending.profile.favoriteMusic,
      birthday: pending.profile.birthday,
      bio: pending.profile.bio
    });
    db.markUserEmailVerified(user.id);
    pendingVerifications.delete(email);
  } catch (_err) {
    return res.status(400).render('verify-email', {
      title: 'Verify Email',
      email,
      error: 'Could not complete registration. Try again.',
      info: null
    });
  }

  return res.redirect('/login?registered=1');
});

app.get('/login', (req, res) => {
  if (req.session.user) {
    return res.redirect('/home');
  }
  return res.render('login', {
    title: 'Friend Circle Login',
    error: null,
    notice: req.query.registered ? 'Registration complete. Please log in.' : null,
    isAdminLogin: false
  });
});

app.post('/login', authLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = db.findUserByEmail(email);

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).render('login', {
      title: 'Friend Circle Login',
      error: 'Invalid email or password.',
      notice: null,
      isAdminLogin: false
    });
  }

  if (!user.email_verified && user.role !== 'admin') {
    return res.redirect(`/verify-email?email=${encodeURIComponent(email)}`);
  }

  req.session.regenerate((err) => {
    if (err) {
      return res.status(500).render('login', {
        title: 'Friend Circle Login',
        error: 'Could not start session. Please try again.',
        notice: null,
        isAdminLogin: false
      });
    }
    req.session.user = { id: user.id, email: user.email, role: user.role, display_name: user.display_name };
    return res.redirect('/home');
  });
});

app.get('/admin/login', (req, res) => {
  if (req.session.user && req.session.user.role === 'admin') {
    return res.redirect('/admin');
  }
  return res.render('login', {
    title: 'Admin Login',
    error: null,
    notice: null,
    isAdminLogin: true
  });
});

app.post('/admin/login', authLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = db.findUserByEmail(email);

  if (!user || user.role !== 'admin' || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).render('login', {
      title: 'Admin Login',
      error: 'Invalid admin credentials.',
      notice: null,
      isAdminLogin: true
    });
  }

  req.session.regenerate((err) => {
    if (err) {
      return res.status(500).render('login', {
        title: 'Admin Login',
        error: 'Could not start admin session. Please try again.',
        notice: null,
        isAdminLogin: true
      });
    }
    req.session.user = { id: user.id, email: user.email, role: user.role, display_name: user.display_name };
    return res.redirect('/admin');
  });
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('friend.sid');
    res.redirect('/login');
  });
});

app.get('/home', requireAuth, (req, res) => {
  return res.render('home', {
    title: 'Home',
    user: req.session.user,
    friends: db.listFriends()
  });
});

app.get('/friend/:id', requireAuth, (req, res) => {
  const friend = db.getFriendById(Number(req.params.id));
  if (!friend) {
    return res.status(404).send('Friend not found.');
  }

  const canQuickMessage = friend.user_id && friend.user_id !== req.session.user.id;

  return res.render('friend-profile', {
    title: friend.display_name,
    user: req.session.user,
    friend,
    canQuickMessage
  });
});

app.post('/friend/:id/goofy-upload', requireAuth, imageUpload.single('goofy_image'), (req, res) => {
  const friendId = Number(req.params.id);
  const friend = db.getFriendById(friendId);
  if (!friend || !req.file) {
    return res.redirect(`/friend/${friendId}`);
  }

  db.updateFriend(friendId, {
    goofy_image: req.file.filename
  });

  return res.redirect(`/friend/${friendId}`);
});

app.get('/messages', requireAuth, (req, res) => {
  const users = db.listUsers().filter((u) => u.id !== req.session.user.id);
  const userMap = getUserMap();
  const privateSessions = buildPrivateSessionsForUser(req.session.user.id, userMap);
  const activeMode = req.query.mode === 'group' ? 'group' : 'private';

  const requestedChatUserId = req.query.user ? Number(req.query.user) : null;
  const requestedUserExists = requestedChatUserId && userMap.has(requestedChatUserId);
  let activeChatUserId = activeMode === 'private' && requestedUserExists ? requestedChatUserId : null;

  if (!activeChatUserId && privateSessions.length) {
    activeChatUserId = privateSessions[0].other_user_id;
  }

  if (
    activeChatUserId &&
    activeChatUserId !== req.session.user.id &&
    !privateSessions.some((session) => session.other_user_id === activeChatUserId)
  ) {
    const starter = userMap.get(activeChatUserId);
    if (starter) {
      privateSessions.unshift({
        other_user_id: starter.id,
        other_user_name: starter.display_name || starter.email,
        other_user_email: starter.email,
        last_message: 'No messages yet',
        last_message_at: '',
        last_sender_id: null,
        message_count: 0
      });
    }
  }

  let privateMessages = [];
  if (activeChatUserId) {
    const seenUpdate = db.markPrivateMessagesSeen(req.session.user.id, activeChatUserId);
    if (seenUpdate.updatedCount > 0) {
      io.to(`user:${activeChatUserId}`).emit('private_seen', {
        seenByUserId: req.session.user.id,
        withUserId: activeChatUserId,
        seenAt: seenUpdate.seenAt
      });
    }

    privateMessages = db.listPrivateMessagesBetween(req.session.user.id, activeChatUserId).map((msg) => ({
      ...msg,
      sender_name: userMap.get(msg.sender_id)?.display_name || userMap.get(msg.sender_id)?.email || 'Unknown'
    }));
  }

  const groupMessages = db.listGroupMessages().map((msg) => ({
    ...msg,
    sender_name: userMap.get(msg.sender_id)?.display_name || userMap.get(msg.sender_id)?.email || 'Unknown'
  }));

  let lastOutgoingSeenAt = null;
  for (let index = privateMessages.length - 1; index >= 0; index -= 1) {
    const message = privateMessages[index];
    if (message.sender_id === req.session.user.id) {
      lastOutgoingSeenAt = message.seen_at || null;
      break;
    }
  }

  return res.render('messages', {
    title: 'Messages',
    user: req.session.user,
    users,
    activeMode,
    privateSessions,
    onlineUserIds: onlineUserIdsList(),
    activeChatUserId,
    privateMessages,
    groupMessages,
    lastOutgoingSeenAt
  });
});

app.post('/messages/private', requireAuth, messageLimiter, (req, res) => {
  const receiverId = Number(req.body.receiver_id);
  const content = String(req.body.content || '').trim();

  if (!receiverId || !content) {
    return res.redirect('/messages');
  }

  db.createPrivateMessage({
    sender_id: req.session.user.id,
    receiver_id: receiverId,
    content
  });
  return res.redirect(`/messages?user=${receiverId}`);
});

app.post('/messages/group', requireAuth, messageLimiter, (req, res) => {
  const content = String(req.body.content || '').trim();
  if (!content) {
    return res.redirect('/messages?mode=group');
  }
  db.createGroupMessage({ sender_id: req.session.user.id, content });
  return res.redirect('/messages?mode=group');
});

app.get('/admin', requireAdmin, (req, res) => {
  const users = db.listUsers();
  const friends = db.listFriends();
  const userMap = getUserMap();
  const privateSessions = buildAllPrivateSessionsForAdmin(userMap);

  const privateMessages = db.listAllPrivateMessages().map((msg) => ({
    ...msg,
    sender_name: userMap.get(msg.sender_id)?.email || 'Unknown',
    receiver_name: userMap.get(msg.receiver_id)?.email || 'Unknown'
  }));

  const groupMessages = db.listAllGroupMessagesDesc().map((msg) => ({
    ...msg,
    sender_name: userMap.get(msg.sender_id)?.email || 'Unknown'
  }));

  return res.render('admin', {
    title: 'Admin Panel',
    user: req.session.user,
    users,
    friends,
    privateSessions,
    privateMessages,
    groupMessages,
    error: null
  });
});

app.post('/admin/users/create', requireAdmin, authLimiter, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '').trim();
  const role = req.body.role === 'admin' ? 'admin' : 'user';
  const profile = sanitizeProfile(req.body);

  if (!db.isEmail(email) || !validPassword(password)) {
    return res.redirect('/admin');
  }

  try {
    const created = db.createUser({
      email,
      passwordHash: bcrypt.hashSync(password, 12),
      role,
      displayName: profile.displayName || email.split('@')[0],
      hobbies: profile.hobbies,
      favoriteFilm: profile.favoriteFilm,
      favoriteFood: profile.favoriteFood,
      favoriteMusic: profile.favoriteMusic,
      birthday: profile.birthday,
      bio: profile.bio
    });
    db.markUserEmailVerified(created.id);
  } catch (_error) {
    const users = db.listUsers();
    const friends = db.listFriends();
    return res.status(400).render('admin', {
      title: 'Admin Panel',
      user: req.session.user,
      users,
      friends,
      privateMessages: [],
      groupMessages: [],
      error: 'Email already exists or invalid input.'
    });
  }

  return res.redirect('/admin');
});

app.post('/admin/users/delete/:id', requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  if (userId === req.session.user.id) {
    return res.redirect('/admin');
  }
  db.deleteUser(userId);
  return res.redirect('/admin');
});

app.post(
  '/admin/friends/create',
  requireAdmin,
  imageUpload.fields([
    { name: 'profile_image', maxCount: 1 },
    { name: 'goofy_image', maxCount: 1 }
  ]),
  (req, res) => {
    db.createFriend({
      display_name: (req.body.display_name || 'Unnamed Friend').trim(),
      user_id: Number(req.body.user_id || 0) || null,
      profile_image: req.files.profile_image?.[0]?.filename || null,
      goofy_image: req.files.goofy_image?.[0]?.filename || null,
      hobbies: req.body.hobbies || '',
      favorite_film: req.body.favorite_film || '',
      favorite_food: req.body.favorite_food || '',
      favorite_music: req.body.favorite_music || '',
      birthday: req.body.birthday || '',
      bio: req.body.bio || '',
      created_by: req.session.user.id
    });
    return res.redirect('/admin');
  }
);

app.post(
  '/admin/friends/update/:id',
  requireAdmin,
  imageUpload.fields([
    { name: 'profile_image', maxCount: 1 },
    { name: 'goofy_image', maxCount: 1 }
  ]),
  (req, res) => {
    const friendId = Number(req.params.id);
    const existing = db.getFriendById(friendId);
    if (!existing) {
      return res.redirect('/admin');
    }

    db.updateFriend(friendId, {
      display_name: req.body.display_name || existing.display_name,
      user_id: Number(req.body.user_id || 0) || null,
      profile_image: req.files.profile_image?.[0]?.filename || existing.profile_image,
      goofy_image: req.files.goofy_image?.[0]?.filename || existing.goofy_image,
      hobbies: req.body.hobbies || '',
      favorite_film: req.body.favorite_film || '',
      favorite_food: req.body.favorite_food || '',
      favorite_music: req.body.favorite_music || '',
      birthday: req.body.birthday || '',
      bio: req.body.bio || ''
    });

    return res.redirect('/admin');
  }
);

app.post('/admin/friends/delete/:id', requireAdmin, (req, res) => {
  db.deleteFriend(Number(req.params.id));
  return res.redirect('/admin');
});

app.use((err, _req, res, _next) => {
  if (err && err.message && err.message.includes('Only images are allowed')) {
    return res.status(400).send('Upload failed: only image files are allowed.');
  }
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).send('Upload failed: image is too large (max 4MB).');
  }
  return res.status(500).send('Something went wrong.');
});

io.on('connection', (socket) => {
  const sessionData = socket.request.session;
  const authUser = sessionData?.user;
  if (!authUser) {
    socket.disconnect(true);
    return;
  }

  socket.join(`user:${authUser.id}`);
  socket.join('group:main');

  onlineUserConnections.set(authUser.id, (onlineUserConnections.get(authUser.id) || 0) + 1);
  io.emit('user_status', {
    userId: authUser.id,
    isOnline: true
  });
  socket.emit('online_snapshot', {
    onlineUserIds: onlineUserIdsList()
  });

  socket.on('private_message', (payload) => {
    const receiverId = Number(payload?.receiverId);
    const content = String(payload?.content || '').trim();
    if (!receiverId || !content || content.length > 1000) {
      return;
    }

    const message = db.createPrivateMessage({
      sender_id: authUser.id,
      receiver_id: receiverId,
      content
    });
    const sender = db.getUserById(authUser.id);
    const response = {
      ...message,
      sender_name: sender?.display_name || sender?.email || 'Unknown'
    };

    io.to(`user:${authUser.id}`).to(`user:${receiverId}`).emit('private_message', response);
  });

  socket.on('mark_private_seen', (payload) => {
    const withUserId = Number(payload?.withUserId);
    if (!withUserId || withUserId === authUser.id) {
      return;
    }

    const seenUpdate = db.markPrivateMessagesSeen(authUser.id, withUserId);
    if (seenUpdate.updatedCount > 0) {
      io.to(`user:${withUserId}`).emit('private_seen', {
        seenByUserId: authUser.id,
        withUserId,
        seenAt: seenUpdate.seenAt
      });
    }
  });

  socket.on('group_message', (payload) => {
    const content = String(payload?.content || '').trim();
    if (!content || content.length > 1000) {
      return;
    }

    const message = db.createGroupMessage({ sender_id: authUser.id, content });
    const sender = db.getUserById(authUser.id);
    io.to('group:main').emit('group_message', {
      ...message,
      sender_name: sender?.display_name || sender?.email || 'Unknown'
    });
  });

  socket.on('disconnect', () => {
    const current = onlineUserConnections.get(authUser.id) || 0;
    const next = Math.max(0, current - 1);

    if (next === 0) {
      onlineUserConnections.delete(authUser.id);
      io.emit('user_status', {
        userId: authUser.id,
        isOnline: false
      });
      return;
    }

    onlineUserConnections.set(authUser.id, next);
  });
});

server.listen(PORT, () => {
  console.log(`Friend Circle app is running at http://localhost:${PORT}`);
  logSmtpStartupStatus();
});
