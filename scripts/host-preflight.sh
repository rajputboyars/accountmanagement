#!/usr/bin/env bash
# Read-only check of a Linux HOST before a Nexora client install or rehearsal. It changes nothing, connects nowhere except to
# test whether the local ports are free, and prints one line per check: PASS, WARN (works, but read the note) or FAIL.
# Exit 0 when nothing FAILED, 1 otherwise. Run it on the real server; running it on a laptop proves nothing about the server.
# Usage: scripts/host-preflight.sh [domain]     (the domain is only used to check that it resolves to this machine's address)
set -u
domain="${1:-}"
fails=0
say() { printf '%-5s %-28s %s\n' "$1" "$2" "$3"; [ "$1" = FAIL ] && fails=$((fails + 1)); return 0; }
have() { command -v "$1" >/dev/null 2>&1; }

if [ "$(uname -s)" = "Linux" ]; then say PASS "os-linux" "$(uname -sr)"; else say FAIL "os-linux" "not Linux ($(uname -s)): a result from this machine is not a Linux host rehearsal"; fi
if have docker; then
  if docker info >/dev/null 2>&1; then say PASS "docker-engine" "$(docker --version 2>/dev/null)"; else say FAIL "docker-engine" "docker is installed but the daemon is not reachable by this user"; fi
  if docker compose version >/dev/null 2>&1; then say PASS "docker-compose-v2" "$(docker compose version --short 2>/dev/null)"; else say FAIL "docker-compose-v2" "'docker compose' (Compose v2) is missing"; fi
else
  say FAIL "docker-engine" "docker is not installed"; say FAIL "docker-compose-v2" "needs docker"
fi
if have node; then
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "${major:-0}" -ge 22 ] 2>/dev/null; then say PASS "node-22" "node $(node -v)"; else say FAIL "node-22" "node $(node -v 2>/dev/null) found; the preflight and smoke scripts need 22 or newer"; fi
else say FAIL "node-22" "node is not installed (needed only for scripts/client-preflight.mjs and scripts/smoke-test.mjs)"; fi
for tool in curl bash sha256sum; do if have "$tool"; then say PASS "tool-$tool" "present"; else say FAIL "tool-$tool" "missing"; fi; done
if have gpg; then say PASS "tool-gpg" "present (backups also carry their own gpg inside the tools image)"; else say WARN "tool-gpg" "not on the host; fine for the Compose backup, needed for manual restores"; fi
if have ssh && have scp; then say PASS "tool-ssh" "ssh and scp present (needed for an ssh off-server destination)"; else say WARN "tool-ssh" "ssh or scp missing: an ssh BACKUP_OFFSITE_DEST cannot be used"; fi

# Resources
cpus="$(nproc 2>/dev/null || echo 0)"; if [ "$cpus" -ge 2 ]; then say PASS "cpu" "$cpus vCPU"; else say FAIL "cpu" "$cpus vCPU (minimum 2)"; fi
mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
if [ "${mem_kb:-0}" -ge 3800000 ]; then say PASS "memory" "$((mem_kb / 1024)) MiB"; else say FAIL "memory" "$((mem_kb / 1024)) MiB (minimum about 4 GiB)"; fi
free_kb="$(df -Pk . 2>/dev/null | awk 'NR==2 {print $4}')"
if [ "${free_kb:-0}" -ge 30000000 ]; then say PASS "disk-free" "$((free_kb / 1024 / 1024)) GiB free here"; else say FAIL "disk-free" "$((free_kb / 1024 / 1024)) GiB free here (need about 30 GiB for images, database and backups)"; fi

# Ports 80 and 443 must be free for the bundled Caddy (or already owned by the client's own proxy: then say so in the install notes)
for port in 80 443; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then say WARN "port-$port" "something already listens on $port: free it or use your own reverse proxy"; else say PASS "port-$port" "free"; fi
done

# Time must be right: TLS certificates and one-time codes depend on it
if have timedatectl; then
  sync="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo unknown)"
  if [ "$sync" = "yes" ]; then say PASS "clock-synchronised" "NTP synchronised"; else say WARN "clock-synchronised" "NTPSynchronized=$sync: enable time sync before going live"; fi
else say WARN "clock-synchronised" "timedatectl not available: confirm the clock is synchronised another way"; fi

# systemd is only needed for the scheduled backup timer
if [ -d /run/systemd/system ] && have systemctl; then say PASS "systemd" "running (the backup timer and ExecStartPost can be rehearsed here)"; else say WARN "systemd" "not running: use cron for the backup schedule; the systemd units are then unverified on this host"; fi

if [ -n "$domain" ]; then
  if have getent; then
    resolved="$(getent hosts "$domain" 2>/dev/null | awk '{print $1}' | head -1)"
    if [ -n "$resolved" ]; then say PASS "dns-resolves" "$domain -> $resolved (compare with this server's public address)"; else say FAIL "dns-resolves" "$domain does not resolve yet: Caddy cannot obtain a certificate"; fi
  else say WARN "dns-resolves" "getent not available"; fi
fi

echo
if [ "$fails" -eq 0 ]; then echo "HOST PREFLIGHT OK (no FAIL). WARN lines are notes, not errors."; exit 0; fi
echo "HOST PREFLIGHT FAILED: $fails check(s) failed."; exit 1
