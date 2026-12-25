const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'shareshelf.db'));
db.exec(`
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id));
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL,
  price INTEGER NOT NULL, location TEXT NOT NULL, image TEXT,
  status TEXT NOT NULL DEFAULT 'available',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id), message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', UNIQUE(item_id, user_id));
`);

const CATEGORIES = ['Books', 'Clothes', 'Electronics', 'Furniture', 'Kitchen', 'Toys', 'Other'];
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const verify = (pw, stored) =>
  crypto.timingSafeEqual(Buffer.from(hash(pw, stored.split(':')[0])), Buffer.from(stored));

function currentUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  return db.prepare(`SELECT u.id, u.name, u.email FROM sessions s
    JOIN users u ON u.id = s.user_id WHERE s.token = ?`).get(token);
}
function auth(req, res, next) {
  req.user = currentUser(req);
  if (!req.user) return res.status(401).json({ error: 'Please log in first.' });
  next();
}
function startSession(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions VALUES (?, ?)').run(token, userId);
  return token;
}

app.post('/api/register', (req, res) => {
  const name = text(req.body.name, 60);
  const email = text(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');
  if (!name || !/^\S+@\S+\.\S+$/.test(email) || password.length < 6)
    return res.status(400).json({ error: 'Enter a name, a valid email and a password of 6+ characters.' });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email))
    return res.status(409).json({ error: 'That email is already registered.' });
  const { lastInsertRowid } = db.prepare('INSERT INTO users (name, email, password) VALUES (?, ?, ?)')
    .run(name, email, hash(password));
  res.status(201).json({ token: startSession(lastInsertRowid), name });
});

app.post('/api/login', (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE email = ?')
    .get(text(req.body.email, 120).toLowerCase());
  if (!user || !verify(String(req.body.password || ''), user.password))
    return res.status(401).json({ error: 'Wrong email or password.' });
  res.json({ token: startSession(user.id), name: user.name });
});

app.get('/api/items', (req, res) => {
  const where = ["i.status = 'available'"];
  const args = [];
  const q = text(req.query.q, 60);
  if (q) {
    where.push('(i.title LIKE ? OR i.description LIKE ? OR i.location LIKE ?)');
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (CATEGORIES.includes(req.query.category)) { where.push('i.category = ?'); args.push(req.query.category); }
  if (req.query.type === 'free') where.push('i.price = 0');
  if (req.query.type === 'sale') where.push('i.price > 0');
  const me = currentUser(req);
  const items = db.prepare(`SELECT i.*, u.name AS owner FROM items i JOIN users u ON u.id = i.owner_id
    WHERE ${where.join(' AND ')} ORDER BY i.id DESC`).all(...args)
    .map(i => ({ ...i, mine: me?.id === i.owner_id }));
  res.json(items);
});

app.get('/api/stats', (req, res) => {
  res.json(db.prepare(`SELECT
    COUNT(*) FILTER (WHERE status = 'available') AS available,
    COUNT(*) FILTER (WHERE status = 'available' AND price = 0) AS free,
    COUNT(*) FILTER (WHERE status = 'given') AS reused FROM items`).get());
});

app.post('/api/items', auth, (req, res) => {
  const title = text(req.body.title, 80);
  const description = text(req.body.description, 500);
  const location = text(req.body.location, 80);
  const price = Number(req.body.price || 0);
  const image = typeof req.body.image === 'string' &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(req.body.image) ? req.body.image : null;
  if (!title || !description || !location || !CATEGORIES.includes(req.body.category))
    return res.status(400).json({ error: 'Fill in title, description, category and location.' });
  if (!Number.isInteger(price) || price < 0 || price > 1000000)
    return res.status(400).json({ error: 'Price must be a whole number, 0 or more.' });
  const { lastInsertRowid } = db.prepare(`INSERT INTO items
    (owner_id, title, description, category, price, location, image) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(req.user.id, title, description, req.body.category, price, location, image);
  res.status(201).json({ id: Number(lastInsertRowid) });
});

app.delete('/api/items/:id', auth, (req, res) => {
  const r = db.prepare('DELETE FROM items WHERE id = ? AND owner_id = ?').run(req.params.id, req.user.id);
  if (!r.changes) return res.status(404).json({ error: 'Item not found.' });
  res.json({ ok: true });
});

app.post('/api/items/:id/requests', auth, (req, res) => {
  const item = db.prepare("SELECT * FROM items WHERE id = ? AND status = 'available'").get(req.params.id);
  const message = text(req.body.message, 300);
  if (!item) return res.status(404).json({ error: 'This item is no longer available.' });
  if (item.owner_id === req.user.id) return res.status(400).json({ error: 'This is your own item.' });
  if (!message) return res.status(400).json({ error: 'Write a short message to the owner.' });
  const r = db.prepare('INSERT OR IGNORE INTO requests (item_id, user_id, message) VALUES (?, ?, ?)')
    .run(item.id, req.user.id, message);
  if (!r.changes) return res.status(409).json({ error: 'You already requested this item.' });
  res.status(201).json({ ok: true });
});

// Contact emails are shared only after the owner accepts a request.
app.get('/api/dashboard', auth, (req, res) => {
  const listings = db.prepare('SELECT id, title, price, status FROM items WHERE owner_id = ? ORDER BY id DESC')
    .all(req.user.id);
  const incoming = db.prepare(`SELECT r.id, r.message, r.status, i.title, u.name,
    CASE WHEN r.status = 'accepted' THEN u.email END AS email
    FROM requests r JOIN items i ON i.id = r.item_id JOIN users u ON u.id = r.user_id
    WHERE i.owner_id = ? ORDER BY r.id DESC`).all(req.user.id);
  const outgoing = db.prepare(`SELECT r.id, r.status, i.title, u.name,
    CASE WHEN r.status = 'accepted' THEN u.email END AS email
    FROM requests r JOIN items i ON i.id = r.item_id JOIN users u ON u.id = i.owner_id
    WHERE r.user_id = ? ORDER BY r.id DESC`).all(req.user.id);
  res.json({ listings, incoming, outgoing });
});

app.post('/api/requests/:id/:action', auth, (req, res) => {
  const { action } = req.params;
  if (!['accept', 'decline'].includes(action)) return res.status(404).json({ error: 'Unknown action.' });
  const r = db.prepare(`SELECT r.*, i.owner_id FROM requests r JOIN items i ON i.id = r.item_id
    WHERE r.id = ?`).get(req.params.id);
  if (!r || r.owner_id !== req.user.id || r.status !== 'pending')
    return res.status(404).json({ error: 'Request not found.' });
  if (action === 'accept') {
    db.prepare("UPDATE requests SET status = 'accepted' WHERE id = ?").run(r.id);
    db.prepare("UPDATE requests SET status = 'declined' WHERE item_id = ? AND status = 'pending'").run(r.item_id);
    db.prepare("UPDATE items SET status = 'given' WHERE id = ?").run(r.item_id);
  } else {
    db.prepare("UPDATE requests SET status = 'declined' WHERE id = ?").run(r.id);
  }
  res.json({ ok: true });
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`ShareShelf running at http://localhost:${port}`));
}
module.exports = app;
