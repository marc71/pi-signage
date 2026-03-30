// ============================================================
//  Pi Signage – Server
//  Express + WebSocket + Auth + File Upload
// ============================================================

require('dotenv').config();

const express      = require('express');
const session      = require('express-session');
const bcrypt       = require('bcryptjs');
const multer       = require('multer');
const path         = require('path');
const fs           = require('fs');
const http         = require('http');
const WebSocket    = require('ws');

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocket.Server({ server });

const PORT         = parseInt(process.env.PORT || '3000');
const CONFIG_FILE  = path.join(__dirname, 'config.json');
const AUTH_FILE    = path.join(__dirname, 'auth.json');
const UPLOADS_DIR  = path.join(__dirname, 'public', 'uploads');

// ── Verzeichnisse sicherstellen ──────────────────────────────
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ── Hilfsfunktionen Config ───────────────────────────────────
function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    const def = { duration: 30, slides: [] };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(def, null, 2));
    return def;
  }
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
  catch { return { duration: 30, slides: [] }; }
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  broadcast({ type: 'config-updated', config });
}

// ── Hilfsfunktionen Auth ─────────────────────────────────────
function loadAuth() {
  if (!fs.existsSync(AUTH_FILE)) {
    const pw   = process.env.ADMIN_PASSWORD || 'admin123';
    const hash = bcrypt.hashSync(pw, 10);
    fs.writeFileSync(AUTH_FILE, JSON.stringify({ passwordHash: hash }, null, 2));
    console.log(`\n⚠️  Standard-Admin-Passwort: "${pw}"  – bitte im Admin-Panel ändern!\n`);
    return { passwordHash: hash };
  }
  return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
}

function saveAuth(auth) {
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2));
}

// ── WebSocket broadcast ──────────────────────────────────────
function broadcast(msg) {
  const data = JSON.stringify(msg);
  wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(data); });
}

// ── Middleware ───────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'pi-signage-' + Date.now(),
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 }   // 24 Stunden
}));

function requireAuth(req, res, next) {
  if (req.session?.authenticated) return next();
  const wantsJson = req.headers.accept?.includes('application/json') || req.xhr;
  return wantsJson ? res.status(401).json({ error: 'Nicht eingeloggt' }) : res.redirect('/login');
}

// ── Multer (Datei-Upload) ────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename:    (_req, file,  cb) => {
    const ext  = path.extname(file.originalname).toLowerCase();
    const safe = ext.match(/\.(jpg|jpeg|png|gif|webp|svg)$/) ? ext : '.jpg';
    cb(null, Date.now() + '-' + Math.round(Math.random() * 1e6) + safe);
  }
});
const upload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    /\.(jpg|jpeg|png|gif|webp|svg)$/i.test(file.originalname)
      ? cb(null, true)
      : cb(new Error('Nur Bilddateien (JPG, PNG, GIF, WebP, SVG) erlaubt'));
  },
  limits: { fileSize: 100 * 1024 * 1024 }  // 100 MB
});

// ── Auth-Routen ──────────────────────────────────────────────
app.get('/login', (_req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'login.html'))
);

app.post('/login', (req, res) => {
  const { password } = req.body;
  const auth = loadAuth();
  if (bcrypt.compareSync(password, auth.passwordHash)) {
    req.session.authenticated = true;
    return res.redirect('/admin');
  }
  res.redirect('/login?error=1');
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// ── Statische Dateien ────────────────────────────────────────
// /admin  → geschützt
app.use('/admin', requireAuth, express.static(path.join(__dirname, 'public', 'admin')));
// Uploads → öffentlich (Slides brauchen sie)
app.use('/uploads', express.static(UPLOADS_DIR));

// ── Slide-Seite (öffentlich, Player navigiert hierher) ───────
app.get('/slide/:slideId', (_req, res) =>
  res.sendFile(path.join(__dirname, 'public', 'slide.html'))
);

// Weiterleitung / → /admin
app.get('/', (_req, res) => res.redirect('/admin'));

// ══════════════════════════════════════════════════════════════
//  REST API
// ══════════════════════════════════════════════════════════════

// ── Öffentlich (Player braucht das) ─────────────────────────
app.get('/api/config', (_req, res) => res.json(loadConfig()));

app.get('/api/slide/:slideId', (req, res) => {
  const config = loadConfig();
  const slide  = config.slides.find(s => s.id === req.params.slideId);
  if (!slide) return res.status(404).json({ error: 'Slide nicht gefunden' });
  res.json(slide);
});

// ── Geschützt ────────────────────────────────────────────────

// Volle Config überschreiben (Reihenfolge, Einstellungen)
app.post('/api/config', requireAuth, (req, res) => {
  const config = req.body;
  if (typeof config.duration !== 'number') return res.status(400).json({ error: 'Ungültige Dauer' });
  saveConfig(config);
  res.json({ success: true });
});

// Neuen Bild-Slide hochladen
app.post('/api/slides/image', requireAuth, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Kein Bild hochgeladen' });
  const config = loadConfig();
  const slide  = {
    id:        'img-' + Date.now(),
    type:      'image',
    name:      (req.body.name || path.basename(req.file.originalname, path.extname(req.file.originalname))).trim(),
    imageUrl:  '/uploads/' + req.file.filename,
    filename:  req.file.filename,
    showTitle: req.body.showTitle === 'true',
    duration:  req.body.duration ? parseInt(req.body.duration) : null
  };
  config.slides.push(slide);
  saveConfig(config);
  res.json({ success: true, slide });
});

// Neuen URL-Slide hinzufügen
app.post('/api/slides/url', requireAuth, (req, res) => {
  const { url, name, duration } = req.body;
  if (!url) return res.status(400).json({ error: 'URL fehlt' });
  const config = loadConfig();
  const slide  = {
    id:       'url-' + Date.now(),
    type:     'url',
    name:     (name || url).trim(),
    url:      url.trim(),
    duration: duration ? parseInt(duration) : null
  };
  config.slides.push(slide);
  saveConfig(config);
  res.json({ success: true, slide });
});

// Slide aktualisieren (Name, URL, Titel-Option, Dauer, neues Bild)
app.put('/api/slides/:slideId', requireAuth, upload.single('image'), (req, res) => {
  const config = loadConfig();
  const slide  = config.slides.find(s => s.id === req.params.slideId);
  if (!slide) return res.status(404).json({ error: 'Slide nicht gefunden' });

  if (req.body.name      !== undefined) slide.name      = req.body.name.trim();
  if (req.body.url       !== undefined) slide.url        = req.body.url.trim();
  if (req.body.showTitle !== undefined) slide.showTitle  = req.body.showTitle === 'true';
  if (req.body.enabled   !== undefined) slide.enabled    = req.body.enabled === 'true';
  if (req.body.duration  !== undefined) {
    slide.duration = req.body.duration ? parseInt(req.body.duration) : null;
  }

  if (req.file) {
    // Altes Bild löschen
    if (slide.filename) {
      const old = path.join(UPLOADS_DIR, slide.filename);
      if (fs.existsSync(old)) fs.unlinkSync(old);
    }
    slide.imageUrl = '/uploads/' + req.file.filename;
    slide.filename = req.file.filename;
  }

  saveConfig(config);
  res.json({ success: true, slide });
});

// Slide löschen
app.delete('/api/slides/:slideId', requireAuth, (req, res) => {
  const config = loadConfig();
  const idx    = config.slides.findIndex(s => s.id === req.params.slideId);
  if (idx === -1) return res.status(404).json({ error: 'Slide nicht gefunden' });

  const slide = config.slides[idx];
  if (slide.filename) {
    const fp = path.join(UPLOADS_DIR, slide.filename);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  }
  config.slides.splice(idx, 1);
  saveConfig(config);
  res.json({ success: true });
});

// Reihenfolge aktualisieren
app.post('/api/slides/reorder', requireAuth, (req, res) => {
  const { slideIds } = req.body;
  if (!Array.isArray(slideIds)) return res.status(400).json({ error: 'slideIds erwartet' });
  const config   = loadConfig();
  const map      = Object.fromEntries(config.slides.map(s => [s.id, s]));
  config.slides  = slideIds.map(id => map[id]).filter(Boolean);
  saveConfig(config);
  res.json({ success: true });
});

// Passwort ändern
app.post('/api/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!newPassword || newPassword.length < 4)
    return res.status(400).json({ error: 'Neues Passwort zu kurz (min. 4 Zeichen)' });
  const auth = loadAuth();
  if (!bcrypt.compareSync(currentPassword, auth.passwordHash))
    return res.status(400).json({ error: 'Aktuelles Passwort falsch' });
  auth.passwordHash = bcrypt.hashSync(newPassword, 10);
  saveAuth(auth);
  res.json({ success: true });
});

// ── Player-Status empfangen & weiterleiten ───────────────────
app.post('/api/player/status', (req, res) => {
  broadcast({ type: 'player-status', ...req.body });
  res.json({ success: true });
});

// ── Playlist neu starten ──────────────────────────────────────
app.post('/api/player/restart', requireAuth, (req, res) => {
  broadcast({ type: 'player-restart' });
  res.json({ success: true });
});

// ══════════════════════════════════════════════════════════════
//  WebSocket
// ══════════════════════════════════════════════════════════════
wss.on('connection', ws => {
  ws.send(JSON.stringify({ type: 'config', config: loadConfig() }));
});

// ── Start ────────────────────────────────────────────────────
loadAuth();   // Passwort-Hash beim Start erzeugen falls nötig

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🖥️  Pi Signage Server läuft`);
  console.log(`   Admin-Panel : http://raspberrypi.local:${PORT}/admin`);
  console.log(`   Lokal       : http://localhost:${PORT}/admin\n`);
});
