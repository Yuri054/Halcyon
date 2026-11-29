# Halcyon roadmap

The goal: as close to the Xbox 360 dashboard as possible, while being a user-friendly,
fully functional Linux gaming front-end. Ticked items are done.

## Top priorities

- [x] **Bluetooth and controller pairing in Halcyon** — Settings › Controllers: nearby pads,
      pair / trust / connect properly (bonded), forget, battery. *(Done; still to add: a
      button-test screen.)*
- [x] **An "apps" tab**, like the 2011 dashboard — YouTube, Jellyfin, a browser, Discord,
      Spotify, Moonlight… launched like games. Brings back the 360's seventh tab.
- [x] **Other stores** — games from Heroic (Epic / GOG), Lutris and itch.io in the library
      beside Steam and the emulators.
- [x] **Per-game Linux settings** in the game card — Proton version, launch options,
      MangoHud, Gamescope, frame cap, GameMode.


## Closer to the 360

- [x] **Ring of light** — the four-quadrant player indicator when a controller connects;
      DualShock / DualSense light bars set to the player's colour.
- [ ] **Gamer card** — your profile as a card (gamerscore, recently played, recent
      achievements); friends' cards the same, with the achievement comparison.
- [ ] **Messages and Party in the Guide** — Steam chat messages and voice chat as the
      360's blades.
- [ ] **Quickplay row** — the "jump back in" strip of the last few games and apps.
- [ ] **Bing-style search** — one search across games, store, movies, music and friends.
- [ ] **Marketplace** — the (switched-off) Steam store view, restyled as the 360's.
- [ ] **Music visualiser** — the 360's "Neon"-style visualiser behind now playing.
- [ ] **Sign-in screen at boot** — "who's playing", for PCs shared by several Steam accounts.

## Everyday usability

- [ ] **First-run setup** — theme, Steam sign-in, API keys, screens, sound output,
      controller pairing.
- [ ] **Display settings** — resolution, refresh rate, VRR, HDR.
- [ ] **Network** — Wi-Fi picker and connection status.
- [ ] **Screenshots and clips** — a gallery of Steam screenshots and recordings.
- [ ] **Halcyon updates** — check for and install new releases from Settings.
- [ ] **Sleep timer / auto power-off** — "turn off after 1 hour idle".

## Later

- [ ] **Fix the Halcyon theme** — outdated and broken. *(Postponed: the 360 theme is now the
      default for new users, and Halcyon is marked as being reworked in the theme list.)*

- [ ] **Windows port** — most of the app is portable; the Linux-only parts are window
      control (COSMIC/Wayland), the Guide button over games (`/dev/input`), sound output
      (`pactl`), emulator and port discovery (Flatpak / AppImage), Steam paths, power and
      autostart. A per-platform layer behind the same functions keeps the interface as is.
