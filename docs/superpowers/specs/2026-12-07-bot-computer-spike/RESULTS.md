# Bot computer spike: results

Date: 2026-12-07. Host: Linux (Arch/omarchy), Docker 29.9.2 (containerd image store, cgroup v2, iptables backend, builtin seccomp), 20 cores, 61 GB RAM, **ufw active**.

Every run used `--cpus 1 --memory 2g --memory-swap 2g` (swap equal to memory, so swap could not hide the cap), with no extra capabilities and no `--privileged`. Idle was also measured after `docker update --memory 1g --memory-swap 1g`. No `OOMKilled` in any run. The only published port in the whole spike was neko case C below, on `127.0.0.1:7920`. Viewers always went through `harness/proxy.ts`, a Bun HTTP+WebSocket proxy on 127.0.0.1:79xx that forwards to the container's bridge IP. The viewer was headless `/usr/bin/chromium` driven by Playwright (`harness/viewer.ts`).

Images under test:
- **neko**: `ghcr.io/m1k1o/neko/xfce:3.2.0`, plus `skd-spike-neko:1`, which adds chromium, xdotool, imagemagick and socat (`neko/Dockerfile`).
- **webtop**: `lscr.io/linuxserver/webtop:ubuntu-xfce` (Ubuntu 26.04, Selkies v2), plus `skd-spike-webtop:1`, which adds imagemagick and socat.
- **minimal-noVNC**: `skd-spike-minimal:1` (`minimal/Dockerfile` and `minimal/start.sh`). It has Ubuntu 24.04, TigerVNC `Xvnc` (X server and VNC in one process), XFCE, websockify, noVNC 1.7.0, Chromium 156 from the xtradeb PPA (Ubuntu's own chromium is a snap), xdotool, scrot, imagemagick, at-spi2-core and libxi6. It runs as user `bot` (uid 1000) with no sudo.

Active stimulus was the same for all three: Chromium maximised on https://en.wikipedia.org/wiki/Linux, the viewer connected through the proxy, and the bot pressing `Page_Down` with xdotool every 5 s. There were 12 `docker stats` samples over about 60 s.

## 1. Results table

| | neko | webtop | minimal-noVNC |
|---|---|---|---|
| **Image size, on disk / compressed** | Upstream 1.65 GB / 0.45 GB. With Chromium and tools: 2.36 GB | Upstream 3.55 GB / 0.86 GB. With imagemagick: 3.57 GB | 1.70 GB, Chromium and all tools included (not pushed, so no compressed figure) |
| **arm64** | Yes: amd64 and arm64 manifests | Yes: amd64 and arm64 manifests | Not built. Every input has arm64: ubuntu:24.04, cua-driver, noVNC (pure JS), and the xtradeb PPA publishes `chromium 156.0.8078.129` for noble arm64 (checked in the PPA's `binary-arm64` index). |
| **Cold start to desktop** | 2.4–5.7 s over three starts (5.7 fresh volume, 2.4 recreated, 5.1 stop/start). Cause of the spread unknown | 2.8 s to the panel. Wallpaper follows within a few seconds | 1.7 s to the desktop icons. Panel drawn under 3 s |
| **Idle RAM at 2g** (60 s+, no viewer) | 145 MiB, 0.0 % CPU | 170 MiB, 0.1 % CPU | 127 MiB, 0.0 % CPU |
| **Idle RAM at 1g** (after a Chromium run, Chromium closed) | 166 MiB, 0.0 % | 179 MiB, 0.2 % | 148 MiB, 0.0 % |
| **Active RAM, average / peak** | 618 / 644 MiB | 523 / 542 MiB | 451 / 484 MiB |
| **Active CPU, average / peak** (% of one core) | **37.9 / 53.8 %**. It encodes continuously at about 25 fps (2346 frames in 95 s) | 8.8 / 26.3 % | **7.5 / 13.4 %** |
| **Viewer bytes in about 95 s** | 24 MB over UDP **beside** the proxy. The proxy carried about 6 KB of signalling | 62 MB through the proxy | 28.5 MB through the proxy |
| **docker stop** | 1.6 s (supervisord is PID 1) | 3.8 s (s6 is PID 1) | 0.2 s (`--init` plus a TERM trap in start.sh that stops Chromium cleanly) |
| **Restart: start to desktop-ready** | 5.1 s | 4.2 s | 1.6 s |
| **File persistence** (named volume on home) | Yes | Yes (`/config`) | Yes |
| **Cookie persistence** | The persistent cookie (`Max-Age`) survives. The session cookie `spike=1` from `httpbin /cookies/set` does **not**. httpbin sets it with no Expires, and Chromium normally drops session cookies on restart (keeping them with session restore was not tested). Cookies were set at least 50 s before `docker stop`. Only minimal is known to stop Chromium gracefully (the trap); neko and webtop likely killed it, and the persistent cookie survived anyway. Same result on all three. | Same | Same |
| **Works through one proxied port alone** | **No, for media.** The page and WebSocket signalling load through the proxy, but video never does (cases below) | **Yes** | **Yes** |
| **Transport** | WebRTC media (UDP, or ICE-TCP), with WebSocket signalling | One WebSocket (Selkies websocket mode is the default; WebRTC is opt-in) | One WebSocket (RFB through websockify) |
| **Input through the proxy** | Only when WebRTC connects (case A or C). Not in case B | Yes: `echo VIEWER_OK > ~/typed.txt` typed through the viewer, file confirmed | Yes: same test, file confirmed |
| **Take-over** (viewer and xdotool together) | Neko has a host lock between web viewers (Request Controls, "host changed" events). xdotool typed while the viewer held host and was not blocked, but this run did not overlap the two (60 a's, then 60 b's), so interleaving was not observed | Both apply, and they corrupt each other: while the viewer typed Shift+A, the bot's `b` came out as `B` because the modifier state is shared. No lock. The viewer also **resizes the X screen to its window** (1920x1080 became 1280x860), which moves the bot's coordinates | Both apply, cleanly interleaved (`AAAAbbAbbA…`). No lock. noVNC `view_only` is client-side only. TigerVNC's `AcceptKeyEvents/AcceptPointerEvents` could be a server-side lock (not tested) |
| **Isolation defaults** | Default bridge: all three containers reached each other's viewer ports (neko :8080, webtop :3000, noVNC :6080) and the internet. Container to host listener on the bridge gateway 172.17.0.1 **timed out**, while the host itself could reach the same listener. ufw is active on this host and is the likely cause; Docker on its own normally allows this. Container to 127.0.0.1 hit only the container's own loopback. 169.254.169.254 timed out (off-GCP, meaningless). With `enable_icc=false` on a user-defined network: container to container blocked by IP and by DNS name, cross-network to the default bridge blocked, internet allowed, host to container allowed (so the proxy works). Neko's own default also calls out to an IP-lookup service and Google STUN. | Same network results | Same network results |
| **Required run flags** | `--shm-size 1g` used, which worked; docs suggest 2g; the minimum was not tested. No caps, no seccomp change, no init (supervisord). The xfce image gives user `neko` passwordless sudo. Chromium needs `--no-sandbox` | `--shm-size 1g` used, as the README recommends (minimum not tested). No `--init` (s6 must be PID 1). No caps. Its `chromium` wrapper adds `--no-sandbox --test-type` whenever seccomp is on. The GUI terminal has passwordless sudo | `--init` (or the trap). `--shm-size 512m` used and worked (minimum not tested). No caps, no sudo. Chromium needs `--no-sandbox` under default seccomp |
| **Chromium sandbox** (all three) | The Docker default seccomp profile blocks user namespaces, which gives "No usable sandbox". The setuid `chromium-sandbox` also fails (EPERM creating namespaces without CAP_SYS_ADMIN). With `--security-opt seccomp=unconfined` and **no caps**, the namespace sandbox works on this Arch kernel. A custom seccomp profile that allows only namespace `clone`/`unshare` should therefore work too, but it was **not tested**, and on an Ubuntu VM AppArmor's userns restriction (named in Chromium's own error) could still block it. | Same | Same |
| **Licence: runs only inside the container** | Neko server (Apache-2.0), Debian packages (XFCE GPL, Xorg MIT, GStreamer LGPL) | Image scripts GPL-3.0, Selkies server and pixelflux MPL-2.0, Ubuntu packages | TigerVNC GPL-2.0, websockify LGPL-3.0, XFCE GPL, Chromium BSD, cua-driver MIT if used |
| **Licence: would be served or vendored from Shikidan** | Neko web client, Apache-2.0 (permissive) | Selkies web client, MPL-2.0 (file-level copyleft; fine to vendor unmodified with notices). It can also be served from the container instead | noVNC core MPL-2.0; HTML and CSS BSD-2; images CC-BY-SA-3.0. Vendor unmodified with notices |
| **Maintenance** | v3.2.0 2026-10-15, v3.1.6 09-30, v3.1.5 08-05, v3.1.0 04-02: a release every 1–2 months | Very active: builds land almost daily (ls333 on 2026-12-06). The README says `latest` rebased onto Selkies 2.3.0 on 12-04; the exact Selkies version in `ubuntu-xfce` was not checked. `latest` changed base OS this year, so tags move fast | noVNC v1.7.0 2026-04-28, v1.6.0 2025-03: about yearly and mature. TigerVNC and XFCE come with the distro. We own the Dockerfile |

The three neko viewer-path cases (`out/neko-{A,B,C}.json`):
- **A, default.** First, neko auto-detected the host's *public* IP as `nat1to1`, so ICE never connected. After setting `NEKO_WEBRTC_IP_RETRIEVAL_URL` to a dead URL, video played. The selected pair was `host/udp 172.17.0.1 -> host/udp 172.17.0.5:56097`: straight to the container over the local bridge, **around** the proxy. That only works because the viewer is on the same host.
- **B, emulating "only 443 open".** The viewer ran with `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` and no extra port. ICE failed and the client kept recreating peers. No video, and input did not arrive. The stock client did **not** fall back to screencast within 45 s. The screencast API itself (`/api/room/screen/cast.jpg`, Bearer token) does work through the HTTP proxy: a 1280x800 JPEG of about 90 KB, about 4 ms per frame locally. A custom client could therefore poll JPEGs, but that is low fps, and input over WebSocket was not verified.
- **C, one extra port.** `NEKO_WEBRTC_TCPMUX=7920` and `NAT1TO1=127.0.0.1`, published on 127.0.0.1:7920. With UDP still disabled in the viewer it connected (`prflx/tcp -> host/tcp 127.0.0.1:7920`), and input worked. This is ICE-TCP, not HTTP, so Caddy's HTTP reverse proxy can't carry it. It would need a raw TCP port open on the VM, Caddy layer4, or TURN (TURN untested; docs only).

## 2. Control layer

**xdotool and screenshots through `docker exec`.** Median of 12 runs on minimal (`out/*-latency.txt`); webtop and neko were within ±10 ms:

| Action | Median |
|---|---|
| `docker exec true` (overhead alone) | 36 ms (neko 40) |
| `xdotool mousemove 640 400 click 1` | 142 ms |
| `xdotool type` 10 chars (12 ms delay) | 103 ms |
| `xdotool key ctrl+a` | 64 ms |
| Screenshot, PNG 1280x800 (`import -window root png:-`) | 103 ms (webtop 83, neko 114) |
| Screenshot, JPEG q80 | 54 ms |

The same commands work on all three (all X11). Webtop needs `XAUTHORITY=/config/.XDG/Xauthority` and ships no screenshot tool, so imagemagick was added. Neko's xfce image ships neither xdotool nor a screenshot tool, so both were added. Webtop's screen geometry follows whichever viewer last connected.

**cua-driver 0.73.3 (MIT).** Installed in about a minute, **inside the container only**. The `linux-x86_64-binary` tarball came from the GitHub release, its sha256 matched `SHA256SUMS`, and it was unpacked to `~/cua`. `install.sh` was not used, because it runs `connect`.
- **Prerequisites:** libxi6, at-spi2-core, and a session D-Bus at a fixed address. start.sh runs `dbus-daemon --address=unix:path=/tmp/dbus-session`.
- **How it runs:** `cua-driver serve` runs in the desktop session, then `docker exec -i -e DBUS_SESSION_BUS_ADDRESS=… <c> cua-driver mcp` speaks stdio MCP. Connecting and listing tools took 150 ms.
- **Tools:** 66, including `list_apps`, `list_windows`, `get_window_state`, `click`, `type_text`, `press_key`, `scroll`, `get_desktop_state`, `zoom`, `get_accessibility_tree`, `browser_*`, `start_recording`, `run_script` and `check_for_update`. The full list is in `out/cua-tools.txt`.
- **Screenshot:** `get_desktop_state` returns an **MCP `image` block (`image/png`, base64, 1280x800, about 122k b64 chars)** plus a text block listing the visible windows with pid and window_id. It takes about 110–130 ms. `max_image_dimension` downsizes the image and maps coordinates back automatically. `get_window_state` returns an AT-SPI tree as markdown plus a PNG image block.
- **Input:** the default "background" delivery was refused because it needs `/dev/uinput`, and Xvnc/Xvfb can't hot-add devices. With `delivery_mode:"foreground"`, `type_text` worked (XTest, 125 ms; the file it typed was created).
- **Telemetry is ON by default.** It was turned off with `cua-driver telemetry disable`.
- **Other candidates:** neko's image has no AT-SPI bus (its logs show AT-SPI errors), so it would need at-spi2-core. Webtop already has a session bus at `/config/.XDG/bus`. cua-driver was not run on either.

**Playwright MCP (`@playwright/mcp` latest, 25 tools, Apache-2.0), attached over CDP.**
- **Setup:** Chromium inside the desktop ran with `--remote-debugging-port=9222 --user-data-dir=<home>/chrome-profile`. Recent Chrome needs a non-default profile directory for this. A `socat TCP-LISTEN:9223 -> 127.0.0.1:9222` inside the container made CDP reachable at `http://<container-ip>:9223` from the host.
- **Result:** `npx @playwright/mcp --cdp-endpoint http://172.17.0.4:9223`, then `browser_navigate https://example.com` (192 ms) and `browser_snapshot` (YAML aria tree, 5 ms). The navigation was **visible on the desktop**: `xdotool getactivewindow getwindowname` returned "Example Domain - Chromium", and `out/min-pwmcp-desktop.png` shows it.
- **Other candidates:** it was used the same way on webtop and neko for the cookie tests, and behaved identically.
- **Caveat:** the CDP forward is reachable from any container on the same network unless ICC is off.

## 3. Could not measure

- **TURN for neko:** no TURN server was available, so it comes from the docs only.
- **Neko input over WebSocket with no WebRTC:** not verified. The stock client never fell back.
- **arm64 at runtime:** there is no arm64 host, and the minimal image was not built for arm64. Package availability was checked; running it was not.
- **GCP-specific behaviour:** 169.254.169.254 (meaningless off-GCP), CPU contention on a real 2 vCPU VM, and viewer quality over real internet latency.
- **Container-to-host reachability under plain Docker defaults:** container-to-gateway traffic timed out here, most likely because of this host's ufw. On a VM without a host firewall, expect it to be reachable.
- **Custom seccomp profile for a sandboxed Chromium:** only `seccomp=unconfined` was tried, on an Arch kernel.
- **Session cookies with session restore on:** not tried.
- **Repeatability:** every start and stop time is a single run.
- **Two desktops awake at once at the caps on 2 vCPU:** only the isolation probe ran three at once, on the 20-core host. From the numbers, two viewed neko desktops would use about 0.8–1.1 cores just encoding; two noVNC desktops about 0.15–0.25.
- **Chromium `SingletonLock` when a profile volume moves to a new container:** the recreated neko container had never run Chromium on that volume before. Webtop's wrapper deletes `Singleton*` on launch.
- **Untested options:** a server-side VNC input lock (`vncconfig -set AcceptKeyEvents=0`), Selkies view-only share links, and Selkies WebRTC mode.
- **cua-driver on webtop and neko:** run on minimal only.
- **Human-perceived viewer fps and latency:** only bytes and frame counts were recorded.
- **Compressed size of the minimal image:** never pushed.

## 4. Recommendation

1. Use **minimal-noVNC**: TigerVNC Xvnc, XFCE, websockify and noVNC, in an image we own. It works through one proxied WebSocket with input, has the lowest RAM (127 MiB idle, 451 MiB active) and CPU (7.5 % active), and the fastest start (1.7 s) and stop (0.2 s).
2. Rule out neko on transport: tested three ways, its media cannot pass a 443-only Caddy HTTP proxy, so it needs UDP or TCP-mux ports or TURN. Its one untuned 30 fps run also used 0.38–0.54 of a core, which matters on 2 vCPU.
3. Webtop is a solid runner-up: one WebSocket and a polished client. But its image is twice the size and fast-moving, the GUI has passwordless sudo, and the viewer resizes the bot's screen.
4. Whichever is chosen: run the desktops on a user-defined network with `enable_icc=false`, keep CDP inside the container, and try a custom seccomp profile (untested) before falling back to `--no-sandbox`. Turn off cua-driver telemetry.

## 5. Teardown proof

All containers, volumes, networks and images created or pulled by the spike were removed by name. `ubuntu:24.04` was never tagged locally (containerd image store). Harness processes (proxy, listeners) were killed by PID. One `npm exec @playwright/mcp@latest` process (PID 940807, started 17:27, before this spike) is not from this spike and was left alone. The BuildKit build cache was **not pruned**. It holds this spike's layers (about 2–3 GB, est.) among 16.84 GB of total cache. The starting size was not recorded, so remove it only if wanted.

```
$ docker ps -a | grep skd-spike-
(exit 1: no matches)
$ docker volume ls | grep skd-spike-
(exit 1: no matches)
$ docker network ls | grep skd-spike-
(exit 1: no matches)
$ docker images (now)
redis:7-alpine 8da19c7399dc 58.9MB
moby/buildkit:buildx-stable-1 cec9f139f45e 367MB
clickhouse/clickhouse-server:26.4 c7796a1335d1 1.14GB
postgres:14.13-alpine 3f5fc44eeb8e 354MB
$ diff start-images.txt end-images.txt
identical
$ diff of docker ps -a names (start vs now)
identical
$ diff volumes
identical
$ diff networks (names)
identical
$ docker buildx du (builder cache left, not pruned)
Reclaimable:	16.84GB
Total:		16.84GB
```
