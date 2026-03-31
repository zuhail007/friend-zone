const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const dataRoot = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : __dirname;

if (!fs.existsSync(dataRoot)) {
  fs.mkdirSync(dataRoot, { recursive: true });
}

const dbPath = path.join(dataRoot, 'social-data.json');

const seed = {
  users: [],
  friends: [],
  privateMessages: [],
  groupMessages: [],
  counters: {
    users: 1,
    friends: 1,
    privateMessages: 1,
    groupMessages: 1
  }
};

function now() {
  return new Date().toISOString();
}

function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').toLowerCase());
}

function normalizeUser(user) {
  return {
    ...user,
    username: user.username || user.email || '',
    email: (user.email || user.username || '').toLowerCase(),
    display_name: user.display_name || user.username || user.email || 'Friend',
    email_verified: user.email_verified !== false
  };
}

function normalizeFriend(friend) {
  return {
    ...friend,
    user_id: Number(friend.user_id || 0) || null,
    hobbies: friend.hobbies || '',
    favorite_film: friend.favorite_film || '',
    favorite_food: friend.favorite_food || '',
    favorite_music: friend.favorite_music || '',
    birthday: friend.birthday || '',
    bio: friend.bio || ''
  };
}

function normalizePrivateMessage(message) {
  return {
    ...message,
    seen_at: message.seen_at || null
  };
}

function nextId(data, key) {
  if (!data.counters[key]) {
    data.counters[key] = 1;
  }
  const id = data.counters[key];
  data.counters[key] += 1;
  return id;
}

function migrateData(data) {
  data.users = (data.users || []).map(normalizeUser);
  data.friends = (data.friends || []).map(normalizeFriend);
  data.privateMessages = (data.privateMessages || []).map(normalizePrivateMessage);
  data.groupMessages = data.groupMessages || [];
  data.counters = data.counters || seed.counters;
}

function readDb() {
  if (!fs.existsSync(dbPath)) {
    fs.writeFileSync(dbPath, JSON.stringify(seed, null, 2), 'utf8');
  }
  const data = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  migrateData(data);
  return data;
}

function writeDb(data) {
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), 'utf8');
}

function ensureDefaultAdmin() {
  const data = readDb();
  const existingAdmin = data.users.find((user) => user.role === 'admin');
  if (existingAdmin) {
    if (!isEmail(existingAdmin.email)) {
      existingAdmin.email = 'admin@friendcircle.local';
      existingAdmin.username = existingAdmin.email;
    }
    existingAdmin.display_name = existingAdmin.display_name || 'Admin';
    existingAdmin.email_verified = true;
    writeDb(data);
    return;
  }

  const adminEmail = 'admin@friendcircle.local';
  data.users.push({
    id: nextId(data, 'users'),
    username: adminEmail,
    email: adminEmail,
    display_name: 'Admin',
    password_hash: bcrypt.hashSync('admin123', 12),
    role: 'admin',
    email_verified: true,
    created_at: now()
  });
  writeDb(data);
}

function listUsers() {
  const data = readDb();
  return [...data.users].sort((a, b) => a.email.localeCompare(b.email));
}

function getUserById(userId) {
  const data = readDb();
  return data.users.find((user) => user.id === userId) || null;
}

function findUserByEmail(email) {
  const data = readDb();
  const normalized = String(email || '').trim().toLowerCase();
  return data.users.find((user) => user.email === normalized) || null;
}

function createUser({ email, passwordHash, role, displayName, hobbies, favoriteFilm, favoriteFood, favoriteMusic, birthday, bio }) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!isEmail(normalizedEmail)) {
    throw new Error('Invalid email');
  }

  const data = readDb();
  if (data.users.some((user) => user.email === normalizedEmail)) {
    throw new Error('Email already exists');
  }

  const user = {
    id: nextId(data, 'users'),
    username: normalizedEmail,
    email: normalizedEmail,
    display_name: displayName || normalizedEmail.split('@')[0],
    password_hash: passwordHash,
    role,
    email_verified: role === 'admin',
    created_at: now()
  };

  data.users.push(user);

  const friend = {
    id: nextId(data, 'friends'),
    user_id: user.id,
    display_name: user.display_name,
    profile_image: null,
    goofy_image: null,
    hobbies: hobbies || '',
    favorite_film: favoriteFilm || '',
    favorite_food: favoriteFood || '',
    favorite_music: favoriteMusic || '',
    birthday: birthday || '',
    bio: bio || '',
    created_by: user.id,
    created_at: now()
  };

  data.friends.push(friend);
  writeDb(data);
  return user;
}

function markUserEmailVerified(userId) {
  const data = readDb();
  const user = data.users.find((item) => item.id === userId);
  if (!user) {
    return null;
  }
  user.email_verified = true;
  writeDb(data);
  return user;
}

function deleteUser(userId) {
  const data = readDb();
  data.users = data.users.filter((user) => user.id !== userId);
  data.friends = data.friends.filter((friend) => friend.user_id !== userId);
  data.privateMessages = data.privateMessages.filter(
    (msg) => msg.sender_id !== userId && msg.receiver_id !== userId
  );
  data.groupMessages = data.groupMessages.filter((msg) => msg.sender_id !== userId);
  writeDb(data);
}

function listFriends() {
  const data = readDb();
  return [...data.friends].sort((a, b) => a.display_name.localeCompare(b.display_name));
}

function getFriendById(friendId) {
  const data = readDb();
  return data.friends.find((friend) => friend.id === friendId) || null;
}

function getFriendByUserId(userId) {
  const data = readDb();
  return data.friends.find((friend) => friend.user_id === userId) || null;
}

function createFriend(friendInput) {
  const data = readDb();
  const friend = normalizeFriend({
    id: nextId(data, 'friends'),
    user_id: Number(friendInput.user_id || 0) || null,
    display_name: friendInput.display_name,
    profile_image: friendInput.profile_image || null,
    goofy_image: friendInput.goofy_image || null,
    hobbies: friendInput.hobbies || '',
    favorite_film: friendInput.favorite_film || '',
    favorite_food: friendInput.favorite_food || '',
    favorite_music: friendInput.favorite_music || '',
    birthday: friendInput.birthday || '',
    bio: friendInput.bio || '',
    created_by: friendInput.created_by || null,
    created_at: now()
  });

  data.friends.push(friend);
  writeDb(data);
  return friend;
}

function updateFriend(friendId, friendInput) {
  const data = readDb();
  const index = data.friends.findIndex((friend) => friend.id === friendId);
  if (index < 0) {
    return null;
  }

  data.friends[index] = normalizeFriend({
    ...data.friends[index],
    ...friendInput
  });
  writeDb(data);
  return data.friends[index];
}

function deleteFriend(friendId) {
  const data = readDb();
  data.friends = data.friends.filter((friend) => friend.id !== friendId);
  writeDb(data);
}

function listPrivateMessagesBetween(userA, userB) {
  const data = readDb();
  return data.privateMessages
    .filter(
      (msg) =>
        (msg.sender_id === userA && msg.receiver_id === userB) ||
        (msg.sender_id === userB && msg.receiver_id === userA)
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function listAllPrivateMessages() {
  const data = readDb();
  return [...data.privateMessages].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function createPrivateMessage({ sender_id, receiver_id, content }) {
  const data = readDb();
  const message = normalizePrivateMessage({
    id: nextId(data, 'privateMessages'),
    sender_id,
    receiver_id,
    content,
    created_at: now(),
    seen_at: null
  });
  data.privateMessages.push(message);
  writeDb(data);
  return message;
}

function markPrivateMessagesSeen(receiverId, senderId) {
  const data = readDb();
  const seenAt = now();
  let updatedCount = 0;

  data.privateMessages.forEach((message) => {
    if (
      message.receiver_id === receiverId &&
      message.sender_id === senderId &&
      !message.seen_at
    ) {
      message.seen_at = seenAt;
      updatedCount += 1;
    }
  });

  if (updatedCount > 0) {
    writeDb(data);
  }

  return {
    updatedCount,
    seenAt
  };
}

function listGroupMessages() {
  const data = readDb();
  return [...data.groupMessages].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function listAllGroupMessagesDesc() {
  const data = readDb();
  return [...data.groupMessages].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function createGroupMessage({ sender_id, content }) {
  const data = readDb();
  const message = {
    id: nextId(data, 'groupMessages'),
    sender_id,
    content,
    created_at: now()
  };
  data.groupMessages.push(message);
  writeDb(data);
  return message;
}

module.exports = {
  ensureDefaultAdmin,
  listUsers,
  getUserById,
  findUserByEmail,
  createUser,
  markUserEmailVerified,
  deleteUser,
  listFriends,
  getFriendById,
  getFriendByUserId,
  createFriend,
  updateFriend,
  deleteFriend,
  listPrivateMessagesBetween,
  listAllPrivateMessages,
  createPrivateMessage,
  markPrivateMessagesSeen,
  listGroupMessages,
  listAllGroupMessagesDesc,
  createGroupMessage,
  isEmail
};
