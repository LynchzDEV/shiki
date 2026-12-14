#!/bin/bash
set -e
rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 /tmp/dbus-session
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session
shutdown() {
  pkill -TERM -u bot chromium || true
  for _ in $(seq 1 30); do pgrep -u bot chromium >/dev/null || break; sleep 0.1; done
  kill $(jobs -p) 2>/dev/null || true
  exit 0
}
trap shutdown TERM INT
dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --fork --nopidfile
Xvnc :1 -geometry 1280x800 -depth 24 -SecurityTypes None -localhost -rfbport 5900 -AlwaysShared &
until xdpyinfo >/dev/null 2>&1; do sleep 0.1; done
startxfce4 >/tmp/xfce.log 2>&1 &
websockify --web /opt/novnc 6080 localhost:5900 >/tmp/websockify.log 2>&1 &
wait -n
