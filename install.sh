#!/usr/bin/env bash
# ============================================================
#  Pi Signage – Installations-Skript
#  Richtet systemd-Services und Autostart ein
#
#  Ausführen mit:   bash install.sh
#  Deinstallieren:  bash install.sh --uninstall
# ============================================================

set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
USER="$(whoami)"
PORT="${PORT:-3000}"
CDP_PORT="${CDP_PORT:-9222}"

# ── Deinstallation ────────────────────────────────────────────
if [[ "$1" == "--uninstall" ]]; then
  echo "🗑️  Pi Signage wird deinstalliert..."
  sudo systemctl stop  pi-signage 2>/dev/null || true
  sudo systemctl disable pi-signage 2>/dev/null || true
  sudo rm -f /etc/systemd/system/pi-signage.service
  rm -f "$HOME/.config/autostart/pi-signage-chromium.desktop"
  sudo systemctl daemon-reload
  echo "✅ Fertig."
  exit 0
fi

echo "============================================"
echo "  Pi Signage Installation"
echo "  Verzeichnis : $DIR"
echo "  Benutzer    : $USER"
echo "============================================"
echo ""

# ── Abhängigkeiten prüfen / installieren ─────────────────────
echo "📦 Prüfe Abhängigkeiten..."

if ! command -v node &>/dev/null; then
  echo "→ Node.js wird installiert..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

if ! command -v chromium-browser &>/dev/null && ! command -v chromium &>/dev/null; then
  echo "→ Chromium wird installiert..."
  sudo apt-get update -qq
  sudo apt-get install -y chromium-browser
fi

if ! command -v unclutter &>/dev/null; then
  echo "→ unclutter wird installiert (Mauszeiger ausblenden)..."
  sudo apt-get install -y unclutter
fi

# Chromium-Befehlsname ermitteln
CHROMIUM_CMD="chromium-browser"
command -v chromium &>/dev/null && CHROMIUM_CMD="chromium"

echo "✓ Node.js : $(node --version)"
echo "✓ Chromium: $CHROMIUM_CMD"

# ── npm install ───────────────────────────────────────────────
echo ""
echo "📦 Node-Module werden installiert..."
cd "$DIR"
npm install --omit=dev

# ── .env anlegen falls nicht vorhanden ───────────────────────
if [ ! -f "$DIR/.env" ]; then
  echo ""
  echo "🔑 .env wird aus .env.example erstellt..."
  cp "$DIR/.env.example" "$DIR/.env"
  # Zufälliges Session-Secret generieren
  SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sed -i "s/mein-geheimes-passwort-hier-aendern/$SECRET/" "$DIR/.env"
  echo "   → .env angelegt (bitte Admin-Passwort anpassen!)"
fi

# ── systemd Service für Server + Player ──────────────────────
echo ""
echo "⚙️  systemd-Service wird eingerichtet..."

sudo tee /etc/systemd/system/pi-signage.service > /dev/null << EOF
[Unit]
Description=Pi Signage Server
After=network.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$DIR
ExecStart=/usr/bin/node $DIR/server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable pi-signage
sudo systemctl restart pi-signage

echo "✓ pi-signage.service aktiv"

# ── Autostart: Chromium + Player beim Desktop-Login ──────────
echo ""
echo "🖥️  Autostart wird eingerichtet..."

AUTOSTART_DIR="$HOME/.config/autostart"
mkdir -p "$AUTOSTART_DIR"

# unclutter-Autostart (Mauszeiger nach 3s Inaktivität ausblenden)
cat > "$AUTOSTART_DIR/pi-signage-unclutter.desktop" << EOF
[Desktop Entry]
Type=Application
Name=Pi Signage Cursor Hide
Comment=Versteckt den Mauszeiger bei Inaktivität
Exec=unclutter -idle 3 -root
X-GNOME-Autostart-enabled=true
EOF

# Chromium-Autostart
cat > "$AUTOSTART_DIR/pi-signage-chromium.desktop" << EOF
[Desktop Entry]
Type=Application
Name=Pi Signage Display
Comment=Startet Chromium im Kiosk-Modus für Pi Signage
Exec=bash -c 'sleep 4 && $CHROMIUM_CMD --kiosk --noerrdialogs --disable-infobars --disable-session-crashed-bubble --disable-features=TranslateUI --remote-debugging-port=$CDP_PORT --no-first-run http://localhost:$PORT'
X-GNOME-Autostart-enabled=true
EOF

# Player-Autostart
cat > "$AUTOSTART_DIR/pi-signage-player.desktop" << EOF
[Desktop Entry]
Type=Application
Name=Pi Signage Player
Comment=Startet den Pi Signage CDP-Controller
Exec=bash -c 'sleep 8 && cd $DIR && /usr/bin/node player.js >> /tmp/pi-signage-player.log 2>&1'
X-GNOME-Autostart-enabled=true
EOF

echo "✓ Autostart-Einträge angelegt"

# ── Bildschirmschoner / Screensaver deaktivieren ─────────────
echo ""
echo "💤 Bildschirmschoner wird deaktiviert..."

# xscreensaver
mkdir -p "$HOME"
if [ -f "$HOME/.xscreensaver" ]; then
  sed -i 's/^mode:.*/mode:\t\toff/' "$HOME/.xscreensaver"
fi

# DPMS (Display Power Management) über xorg.conf.d
sudo mkdir -p /etc/X11/xorg.conf.d
sudo tee /etc/X11/xorg.conf.d/10-blanking.conf > /dev/null << 'EOF'
Section "ServerFlags"
    Option "StandbyTime" "0"
    Option "SuspendTime" "0"
    Option "OffTime"     "0"
    Option "BlankTime"   "0"
EndSection
EOF

echo "✓ Screensaver/DPMS deaktiviert"

# ── Zusammenfassung ───────────────────────────────────────────
echo ""
echo "============================================"
echo "  ✅ Pi Signage erfolgreich installiert!"
echo "============================================"
echo ""
echo "  Admin-Panel  : http://$(hostname).local:$PORT/admin"
echo "  Lokal        : http://localhost:$PORT/admin"
echo ""
echo "  Standard-Passwort: admin123"
echo "  → Bitte sofort im Admin-Panel ändern!"
echo ""
echo "  Service-Verwaltung:"
echo "    sudo systemctl status  pi-signage"
echo "    sudo systemctl restart pi-signage"
echo "    sudo systemctl stop    pi-signage"
echo ""
echo "  Logs:"
echo "    sudo journalctl -u pi-signage -f"
echo "    cat /tmp/pi-signage-player.log"
echo ""
echo "  Neustart des Pi empfohlen, damit Autostart aktiv wird."
echo ""
