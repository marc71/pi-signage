#!/usr/bin/env bash
# ============================================================
#  Pi Signage – Start-Skript (für manuelle Tests)
#  Für den dauerhaften Betrieb: install.sh verwenden
# ============================================================

set -e
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

# .env laden falls vorhanden
[ -f .env ] && export $(grep -v '^#' .env | xargs)

PORT="${PORT:-3000}"
CDP_PORT="${CDP_PORT:-9222}"

echo "🖥️  Pi Signage startet..."

# Node-Module prüfen
if [ ! -d node_modules ]; then
  echo "📦 npm install wird ausgeführt..."
  npm install
fi

# Vorhandene Prozesse stoppen
pkill -f "node server.js"  2>/dev/null || true
pkill -f "node player.js"  2>/dev/null || true
pkill -f "chromium"        2>/dev/null || true
sleep 1

# Server starten
echo "🚀 Server startet auf Port $PORT..."
node server.js &
SERVER_PID=$!
sleep 2

# Mauszeiger nach 3 Sekunden Inaktivität verstecken
echo "🖱️  unclutter startet (Mauszeiger ausblenden)..."
DISPLAY="${DISPLAY:-:0}" unclutter -idle 3 -root &

# Chromium im Kiosk-Modus starten
echo "🌐 Chromium startet..."
DISPLAY="${DISPLAY:-:0}" chromium-browser \
  --kiosk \
  --noerrdialogs \
  --disable-infobars \
  --disable-session-crashed-bubble \
  --disable-features=TranslateUI \
  --remote-debugging-port="$CDP_PORT" \
  --no-first-run \
  --fast \
  --fast-start \
  --disable-default-apps \
  "http://localhost:$PORT" &
CHROMIUM_PID=$!
sleep 3

# Player starten
echo "🎬 Player startet..."
node player.js &
PLAYER_PID=$!

echo ""
echo "✅ Pi Signage läuft!"
echo "   Admin-Panel : http://$(hostname).local:$PORT/admin"
echo "   Lokal       : http://localhost:$PORT/admin"
echo ""
echo "   Server PID   : $SERVER_PID"
echo "   Chromium PID : $CHROMIUM_PID"
echo "   Player PID   : $PLAYER_PID"
echo ""
echo "   Alle Prozesse stoppen: pkill -f pi-signage || bash stop.sh"
echo ""

# Warte auf Ctrl+C und räume dann auf
trap "echo 'Stoppe...'; kill $SERVER_PID $CHROMIUM_PID $PLAYER_PID 2>/dev/null; exit 0" INT TERM

wait $SERVER_PID
