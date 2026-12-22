# Moving from the Pi to the old PC

Status 2026-12-22: prepared, **not started**. The PC still needs hardware work. Nothing on the Pi
changes until step 3.

**There is no x64 build to make.** The `pi-builds` tarballs CI publishes on every master push are
architecture-neutral dlls plus Solace's native library for `linux-arm64` and `linux-x64` side by
side, so the same auto-deploy works on both machines. Verified 2026-12-22 on x64 Ubuntu 24.04 with
the build of `acc93aeb`: both services started and answered, and `deploy.sh` installed that build into
a clean checkout (with `systemctl` stubbed). Not tested on x64: live Solace traffic. To check again,
run the **x64 check** workflow from the Actions tab, or `deploy/smoke-test.sh` on the PC.

## Choices this plan makes

- **Linux, not Windows** (recommendation; the owner has not chosen). The auto-deploy, rollback and
  services are bash and systemd. Ubuntu Server 26.04 LTS has .NET 10 in its own package feed. File
  sharing for the NAS side is Samba on the same install. The Windows download from `release.yml` is
  the local edition, not a server.
- **Same user and path as the Pi: user `JY`, repo at `/home/JY/SwimReader`.** The unit files, the
  deploy timer and the script defaults all name them, so they copy over unedited.
- **The whole repo folder lives on the 1 TB SSD.** Every service writes under its working directory
  there, and that is what the Pi's SD card could not keep up with. No symlinks to the HDD.
- **The HDD holds backups and old replay only.** The app replays from one folder, so an hour moved
  to the HDD must be copied back before it can be played.
- **A new Cloudflare tunnel, not the Pi's.** Two machines running one tunnel both get its visitors,
  and the Pi's tunnel may also carry its other sites. Going back is then one DNS edit.

## Three things that fail without an error

1. **Two machines on one SWIM queue split the feed.** `SWIM_FEED_HOST` in `.env` must equal the
   `hostname` of the one machine that should consume. Unset means no guard at all.
2. **The Pi's deploy timer restarts its services even after you stop them**, on the next merge.
   Stop the timer first.
3. **A copied repo never installs a build by itself.** With no deploy state, the first run records
   the checked-out commit as already deployed and stops. Step 1 writes `none` there to avoid it.

## 1. Set up the PC (any time; the Pi keeps running)

- [ ] Install the OS on the SSD, create user `JY`, and give the PC its own hostname (not `JY5`).
- [ ] BIOS: turn on "restore after power loss". Turn off sleep in the OS.
- [ ] Mount the HDD by UUID in `/etc/fstab` with `nofail`, for example at `/mnt/hdd`.
- [ ] Install the tools and .NET, and put `dotnet` where the units expect it:
      ```bash
      sudo apt install git curl rsync aspnetcore-runtime-10.0
      mkdir -p ~/.dotnet && ln -s /usr/bin/dotnet ~/.dotnet/dotnet
      ```
- [ ] Clone the repo to a scratch folder and check that the build runs on this hardware. It must
      end in `PASS`:
      ```bash
      git clone https://github.com/yanjz124/SwimReader /tmp/swim-check && /tmp/swim-check/deploy/smoke-test.sh
      ```
- [ ] On the Pi, record what is there now (read only):
      ```bash
      systemctl cat sfdps-eram swimreader-stdds swimreader-deploy.service swimreader-deploy.timer
      grep -E '^SWIM_FEED_HOST|_CAP_GB|_FLOWS|=/' /home/JY/SwimReader/.env   # guard, caps, flows, absolute paths
      grep -A20 ingress ~/.cloudflared/config.yml                            # which sites the tunnel carries
      du -sh /home/JY/SwimReader
      ```
      An absolute path outside the repo in `.env` or a unit needs its own copy step.
- [ ] Copy the units, including the drop-in `sfdps-eram.service.d/gc.conf`, and
      `/etc/sudoers.d/swimreader` to the same places on the PC, then `sudo systemctl daemon-reload`.
      Don't enable them yet.
- [ ] Do **not** copy the Pi's `/etc/watchdog.conf` or `/etc/sysctl.d/90-swim-dirty.conf`. Both are
      tuned for the Pi's memory pages and SD card.

## 2. First copy and rehearsal (the Pi keeps running)

- [ ] On the PC, copy the whole folder. `-a` matters: the replay cap deletes oldest by file date.
      Copying everything also brings what git does not have (`.env`, all the history folders,
      `aircraft-db`, `incidents`, `ladd`, the FDIO font, video maps):
      ```bash
      rsync -aH --info=progress2 --exclude=bin/ --exclude=obj/ JY@JY5:/home/JY/SwimReader/ /home/JY/SwimReader/
      ```
- [ ] Edit the PC's `.env` for the rehearsal:
      - `SWIM_FEED_HOST=<the Pi's hostname>`, so the PC stays off the queues.
      - `TELEGRAM_BOT_TOKEN=` (blank). The bot ignores the feed guard, and two copies would fight
        over the same messages.
- [ ] Install the current build. This also starts both services:
      ```bash
      mkdir -p ~/.local/state/swimreader-deploy && echo none > ~/.local/state/swimreader-deploy/deployed
      /home/JY/SwimReader/deploy/check-deploy.sh
      ```
      It should say "Installed CI build" twice. "Building ... here" means CI has no build for that
      commit, or a unit's `ExecStart` is not running the built dll.
- [ ] Open `http://<pc>:5001`: the home page says **FEED OFF**, pages load, a replay plays. Check
      that `journalctl -u swimreader-stdds` says "SCDS feed NOT started".
- [ ] Create the PC's tunnel and send only `swim.vncrcc.org` to `http://127.0.0.1:5001` in its
      `config.yml`. **Don't touch DNS yet**:
      ```bash
      cloudflared tunnel login && cloudflared tunnel create swim-pc
      sudo cloudflared --config /home/JY/.cloudflared/config.yml service install
      ```
- [ ] Stop the rehearsal: `sudo systemctl stop sfdps-eram swimreader-stdds`.

## 3. Switch over (overnight, when traffic is lowest)

Finish within 60 minutes of stopping the Pi. An older flight cache is not reloaded, so the scopes
would start empty.

- [ ] **Pi:** stop the timer first, then the services, and keep them off after a reboot. Leave
      `cloudflared` and the Pi's other services running.
      ```bash
      sudo systemctl disable --now swimreader-deploy.timer
      sudo systemctl disable --now sfdps-eram swimreader-stdds
      ```
- [ ] **PC:** run the final copy. `--delete` clears whatever the rehearsal wrote, and `.env` is kept.
      Run it with `-n` first and read the list:
      ```bash
      rsync -aH --delete --exclude=bin/ --exclude=obj/ --exclude=/.env JY@JY5:/home/JY/SwimReader/ /home/JY/SwimReader/
      ```
- [ ] **PC `.env`:** set `SWIM_FEED_HOST` to the PC's `hostname`, and put the Telegram token back.
- [ ] **Pi `.env`:** set `SWIM_FEED_HOST` to the PC's hostname too. If someone starts the Pi by
      mistake, it stays off the queues.
- [ ] **PC:** `sudo systemctl enable --now sfdps-eram swimreader-stdds swimreader-deploy.timer`
- [ ] **Cloudflare dashboard:** point the `swim` CNAME at `<new tunnel id>.cfargotunnel.com`.

## 4. Check it

- [ ] The home page shows the feed live, and `/api/feed` (signed in) shows every feed receiving.
- [ ] Flights update about every 10 s. Around 16 s means something else is on the queue.
- [ ] `https://swim.vncrcc.org` still asks for the password, and `/eram`, `/asdex`, `/stars` move.
- [ ] The Telegram bot answers a callsign.
- [ ] Reboot the PC once: both services, the tunnel and the timer come back by themselves.
- [ ] The next merge to master deploys within a few minutes (`journalctl -u swimreader-deploy`).

**To go back:** on the PC, `disable --now` the timer and both services. Set `SWIM_FEED_HOST` on both
machines to the Pi's hostname, `enable --now` the three units on the Pi, and point the CNAME at the
old tunnel (ID in [`deployment-pi.md`](deployment-pi.md)). What the PC recorded stays on the PC.

## 5. After a good week

- [ ] Raise the caps in `.env` for the bigger disk. `REPLAY_CAP_GB` defaults to 30, `HISTORY_CAP_GB`
      to 25 and `TDLS_CAP_GB` to 5. 400 for replay leaves plenty of room on 1 TB.
- [ ] Nightly backup to the HDD. Replay is left out because it is large and expires anyway:
      ```bash
      rsync -aH --exclude=bin/ --exclude=obj/ --exclude=replay/ --exclude=heatmap-cache/ /home/JY/SwimReader/ /mnt/hdd/swim-backup/
      ```
      There is no `--delete`, so a file lost on the SSD survives here. The backup holds `.env` and the
      LADD list: `chmod 700` the folder and keep it out of any network share.
- [ ] Re-measure the settings chosen for four slow cores: the `*_FLOWS` counts
      ([`feed-flows-and-lag.md`](feed-flows-and-lag.md)), `DOTNET_GCgen0size`, and workstation GC.
- [ ] Update [`deployment-pi.md`](deployment-pi.md) and `CLAUDE.md` with the new host, then delete the
      Pi's copy once a backup has been restored successfully.
