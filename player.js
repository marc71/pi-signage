// ============================================================
//  Pi Signage – Player (CDP-Controller)
//  Steuert Chromium via Chrome DevTools Protocol
// ============================================================

require('dotenv').config();

const CDP     = require('chrome-remote-interface');
const WebSocket = require('ws');
const fs      = require('fs');
const path    = require('path');
const http    = require('http');

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:3000';
const CDP_PORT   = parseInt(process.env.CDP_PORT || '9222');
const PORT       = parseInt(process.env.PORT     || '3000');
const CONFIG_FILE = path.join(__dirname, 'config.json');

let config       = null;
let currentIndex = 0;
let slideTimer   = null;
let cdpClient    = null;
let wsClient     = null;
let isNavigating = false;

// ── Config laden ─────────────────────────────────────────────
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE))
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (_) {}
  return { duration: 30, slides: [] };
}

// ── URL eines Slides ermitteln ────────────────────────────────
function slideUrl(slide) {
  if (slide.type === 'image') return `${SERVER_URL}/slide/${slide.id}`;
  return slide.url;
}

// ── Status an Server melden ───────────────────────────────────
function reportStatus(slide, index) {
  const body = JSON.stringify({ index, name: slide?.name, url: slideUrl(slide) });
  try {
    const u = new URL(`${SERVER_URL}/api/player/status`);
    const req = http.request({
      hostname: u.hostname, port: u.port || 80,
      path: u.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    });
    req.write(body);
    req.end();
  } catch (_) {}
}

// ── Navigation ────────────────────────────────────────────────
async function navigateTo(url) {
  if (!cdpClient || isNavigating) return;
  isNavigating = true;
  try {
    console.log(`→ ${url}`);
    await cdpClient.Page.navigate({ url });
    // Warte auf loadEventFired oder max. 15 Sekunden
    await Promise.race([
      new Promise(resolve => {
        const handler = () => { cdpClient.Page.removeListener('loadEventFired', handler); resolve(); };
        cdpClient.Page.on('loadEventFired', handler);
      }),
      new Promise(resolve => setTimeout(resolve, 15000))
    ]);
  } catch (err) {
    console.error('Navigation fehlgeschlagen:', err.message);
  } finally {
    isNavigating = false;
  }
}

// ── Nächsten Slide planen ─────────────────────────────────────
function scheduleNext(durationSec) {
  if (slideTimer) clearTimeout(slideTimer);
  slideTimer = setTimeout(showCurrentSlide, durationSec * 1000);
}

// ── Aktuellen Slide anzeigen ──────────────────────────────────
async function showCurrentSlide() {
  config = loadConfig();

  if (!config.slides?.length) {
    console.log('Keine Slides konfiguriert – warte 5s...');
    scheduleNext(5);
    return;
  }

  currentIndex = currentIndex % config.slides.length;
  const slide  = config.slides[currentIndex];
  const dur    = slide.duration ?? config.duration ?? 30;

  await navigateTo(slideUrl(slide));
  reportStatus(slide, currentIndex);

  console.log(`[${currentIndex + 1}/${config.slides.length}] "${slide.name}" → ${dur}s`);

  currentIndex = (currentIndex + 1) % config.slides.length;
  scheduleNext(dur);
}

// ── WebSocket-Verbindung zum Server ───────────────────────────
function connectWS() {
  try {
    wsClient = new WebSocket(`ws://localhost:${PORT}`);

    wsClient.on('message', data => {
      try {
        const msg = JSON.parse(data);
        if (msg.type === 'config-updated') {
          console.log('⟳ Config geändert – starte Playlist von vorne');
          config       = msg.config;
          currentIndex = 0;
          if (slideTimer) clearTimeout(slideTimer);
          showCurrentSlide();
        }
      } catch (_) {}
    });

    wsClient.on('error', () => {}); // still reconnects on 'close'
    wsClient.on('close', () => setTimeout(connectWS, 5000));
  } catch (_) {
    setTimeout(connectWS, 5000);
  }
}

// ── CDP-Verbindung zu Chromium ────────────────────────────────
async function connectCDP() {
  try {
    console.log(`Verbinde mit Chromium auf Port ${CDP_PORT}...`);
    cdpClient = await CDP({ port: CDP_PORT });
    await cdpClient.Page.enable();
    console.log('✓ Chromium verbunden');

    cdpClient.on('disconnect', () => {
      console.log('⚠️  Chromium-Verbindung verloren – versuche erneut...');
      cdpClient = null;
      if (slideTimer) clearTimeout(slideTimer);
      setTimeout(() => connectCDP().then(() => showCurrentSlide()), 3000);
    });

    return true;
  } catch (err) {
    console.error('CDP-Fehler:', err.message);
    return false;
  }
}

// ── Start ─────────────────────────────────────────────────────
async function start() {
  console.log('\n🎬 Pi Signage Player startet...');

  connectWS();

  // Warte bis Server und Chromium bereit sind
  console.log('Warte 4s auf Chromium...');
  await new Promise(r => setTimeout(r, 4000));

  let ok = false;
  while (!ok) {
    ok = await connectCDP();
    if (!ok) {
      console.log('Chromium noch nicht bereit – warte 3s...');
      await new Promise(r => setTimeout(r, 3000));
    }
  }

  await showCurrentSlide();
}

start().catch(console.error);
