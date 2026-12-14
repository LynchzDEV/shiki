**Agent desktops on the GCE VM: docs-only research**

**1. Runtime**

| | (a) rootless Podman, dedicated `kdesk` | (b) rootless Docker | (c) rootful + root helper |
|---|---|---|---|
| Escape lands as | `kdesk`/subuids [1] | daemon user [2] | root ("requires root privileges") [3] |
| kbot→root? | No; worst case = `kdesk` (kbot uses its API socket) | No | Only if helper airtight |
| cgroup v2 | systemd v255 delegates `pids memory cpu` [4] (Docker: "typically only memory and pids" [5]); cpuset/io need drop-in [5][6]; noble=255 UNVERIFIED | same [5] | native |
| Lifecycle | Quadlet incl. `.volume` [7], daemonless; linger UNVERIFIED | per-user daemon | helper |
| Noble | Podman 4.9.3 [8] | rootlesskit needs AppArmor profile [9] | mature |

**Recommend (a):** escape lands on a secret-free UID, not kbot or root.

**2. Egress**
- Podman 4.9.3: slirp4netns, `allow_host_loopback=false` [10]. Newer Podman: pasta with `--no-map-gw` plus `--map-guest-addr 169.254.1.2` [11]; bare pasta maps gateway→host loopback [12]; noble's passt is Feb 2024 [13] (UNVERIFIED). Rootless Docker: `--disable-host-loopback` default [14].
- Flags cover loopback only and kbot sets them. GCP can't fence metadata: VPC firewall rules don't apply [15]; no per-VM switch found (UNVERIFIED); any reader sees all custom metadata [16].
- Rootful: DOCKER-USER is under FORWARD [17]; host-INPUT and `enable_icc` UNVERIFIED.
- **Fence:** one-time root nftables output rule by UID [18]; egress-as-`kdesk` UNVERIFIED (check 1):

```
table inet desk {
 chain out { type filter hook output priority 0; meta skuid { <kdesk-uid>, <subuid-range> } jump fence }
 chain fence { ct state established,related accept
  ip daddr { 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 100.64.0.0/10 } drop
  ip6 daddr { ::1, fe80::/10, fc00::/7 } drop } }
```
`established` keeps viewer replies; fc00::/7 covers fd20:ce::254 [16]. GCE DNS is 169.254.169.254 [19]: set `--dns 1.1.1.1`. One netns per desktop, no shared `podman network`.

**3. gVisor**
systrap (default) suits VMs without virtualization [20]. Docker: `runsc install` [21]; netstack isolates host stack [22]. Rootless Podman: #11543 open, needs `ignore-cgroups` (no limits), maintainers suggest host networking [23]; netstack not rootless [24]. Xvfb/XFCE/Chromium unlisted [25]: UNVERIFIED. GKE Sandbox targets untrusted code [26]. **Skip in v1**; only pays off with (c).

**4. Viewer over 443**
- **noVNC + websockify:** a WebSocket-to-TCP bridge [27], and Caddy proxies WebSockets [28]. Fits.
- **Selkies:** uses WebSockets by default [29]. For WebRTC, "A reverse proxy alone is not enough" [30]. WS mode fits.
- **neko v3:** the mux port 59000 carries ICE, not HTTP [31], and TURN-over-TLS on 443 is undocumented. Its JPEG screencast is off by default and "high latency" [32]. Doesn't fit.

Bind to 127.0.0.1 behind Shikidan's proxy, plus a per-desktop token (any local process reaches loopback).

**5. Comparables**
- Anthropic demo: one Ubuntu 22.04 container, Xvfb/x11vnc/noVNC/Firefox [33]; advises dedicated VM/container, domain allowlist; "weakly separated" [34].
- E2B: Xfce [35] in one Firecracker microVM per sandbox with per-sandbox nftables egress [36].
- OpenAI CUA sample: "do not provide an operating-system sandbox" [37].
- Kasm: per-session containers, egress plugin [38]; forum: defaults reach host/LAN [39] (UNVERIFIED).
- Browserbase: one VM per browser, isolated subnet, destroyed per session [40]. Steel: Docker image [41].

Pattern: hardware isolation + per-sandbox egress firewall. Here: unprivileged UID + host fence; a separate VM is stronger.

**6. Portability**
Podman machine: VM, rootless default [42]; Docker Desktop/OrbStack/WSL2 UNVERIFIED. Fence and gVisor are Linux-host only: dev runs unfenced. arm64: neko chromium/xfce [43], webtop [44]; Ubuntu's chromium deb is a snap wrapper [45], so use another Chromium source.

**Recommended stack**
- Rootless Podman as `kdesk`, Quadlet units, kbot via `kdesk`'s API socket.
- Per desktop: own netns, public `--dns`, cpu/memory/pids limits, fresh browser profile.
- Chromium's own sandbox on; no gVisor in v1.
- nftables UID fence above.
- Viewer: Selkies WS mode or noVNC on loopback, gated by Shikidan over 443.

**Residual risks:** kernel LPE from `kdesk`; Chromium with `--no-sandbox`; shared `kdesk` lets one escape reach the other desktop; no microVM; prompt injection inside the desktop.

**Verify on the VM:** (1) nft counters match `kdesk`; metadata, 127.0.0.1:7777/:4180 and VPC IP fail from a container, internet works; (2) systemd version, `cgroup.controllers`; (3) AppArmor userns restriction [9]; (4) `chrome://sandbox`; (5) Quadlet, linger, passt on 4.9.3; (6) load with 2 desktops.

Refs: [1] gvisor.dev/docs/user_guide/rootless [2] docs.docker.com/engine/security/rootless [3] docs.docker.com/engine/security [4] github.com/systemd/systemd/blob/v255/units/user@.service.in [5] docs.docker.com/engine/security/rootless/tips [6] github.com/containers/podman/blob/main/troubleshooting.md [7] docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html [8] launchpad.net/ubuntu/+source/libpod [9] docs.docker.com/engine/security/rootless/troubleshoot [10] docs.podman.io/en/v4.9.3/markdown/podman-run.1.html [11] docs.podman.io/en/latest/markdown/podman-run.1.html [12] passt.top/builds/latest/web/passt.1.html [13] launchpad.net/ubuntu/+source/passt [14] github.com/moby/moby/blob/master/contrib/dockerd-rootless.sh [15] docs.cloud.google.com/firewall/docs/firewalls [16] docs.cloud.google.com/compute/docs/metadata/overview [17] docs.docker.com/engine/network/firewall-iptables [18] wiki.nftables.org/wiki-nftables/index.php/Matching_packet_metainformation [19] cloud.google.com/compute/docs/internal-dns [20] gvisor.dev/docs/architecture_guide/platforms [21] gvisor.dev/docs/user_guide/quick_start/docker [22] gvisor.dev/docs/user_guide/networking [23] github.com/google/gvisor/issues/11543 [24] github.com/google/gvisor/issues/10359 [25] gvisor.dev/docs/user_guide/compatibility [26] docs.cloud.google.com/kubernetes-engine/docs/concepts/sandbox-pods [27] github.com/novnc/websockify [28] caddyserver.com/docs/caddyfile/directives/reverse_proxy [29] github.com/selkies-project/selkies [30] docs.linuxserver.io/selkies/user-guide/webrtc [31] neko.m1k1o.net/docs/v3/configuration/webrtc [32] neko.m1k1o.net/docs/v3/configuration/capture [33] github.com/anthropics/claude-quickstarts/blob/main/computer-use-demo/Dockerfile [34] github.com/anthropics/claude-quickstarts/tree/main/computer-use-demo [35] github.com/e2b-dev/desktop [36] github.com/e2b-dev/infra [37] github.com/openai/openai-cua-sample-app [38] docs.kasm.com/docs/guide/egress/index.html [39] forums.docker.com/t/docker-network-firewalling-for-kasm-worskpace/146397 [40] docs.browserbase.com/guides/security [41] github.com/steel-dev/steel-browser [42] docs.podman.io/en/latest/markdown/podman-machine-init.1.html [43] github.com/m1k1o/neko/blob/master/.github/workflows/ghcr.yml [44] docs.linuxserver.io/images/docker-webtop [45] ubuntu.com/blog/chromium-in-ubuntu-deb-to-snap-transition

Not checked: Chromium under gVisor, Docker Desktop/OrbStack/WSL2, Kasm pages (snippets only), noble's systemd patches. The UID fence is my design, unproven until check 1.

Safety: none touched (docs only) | no payment | prod impact no; the fence is a future root change on the prod VM needing owner approval.
