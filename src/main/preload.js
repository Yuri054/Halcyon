'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('halcyon', {
  library: {
    get: call('library:get'),
    rescan: call('library:rescan'),
  },
  game: {
    launch: call('game:launch'),
    patch: call('game:patch'),
    summon: call('game:summon'),
    quit: call('game:quit'),
    resume: call('game:resume'),
  },
  custom: {
    save: call('custom:save'),
    remove: call('custom:remove'),
  },
  collections: {
    create: call('collections:create'),
    rename: call('collections:rename'),
    remove: call('collections:remove'),
  },
  emulators: {
    configure: call('emulators:configure'),
    configureSystem: call('systems:configure'),
    open: call('emulators:open'),
    plan: call('emulators:plan'),
    install: call('emulators:install'),
    cancelInstall: call('emulators:cancelInstall'),
    openPage: call('emulators:openPage'),
    addRoot: call('roms:addRoot'),
    removeRoot: call('roms:removeRoot'),
  },
  steam: {
    open: call('steam:open'),
    action: call('steam:action'),
    leaveBigPicture: call('steam:leaveBigPicture'),
    openBigPicture: call('steam:openBigPicture'),
    uninstall: call('steam:uninstall'),
    install: call('steam:install'),
    installFolders: call('steam:installFolders'),
    skipShaders: call('steam:skipShaders'),
    hookStatus: call('steam:hookStatus'),
    setKey: call('steam:setKey'),
    addRoot: call('steam:addRoot'),
    removeRoot: call('steam:removeRoot'),
  },
  settings: { set: call('settings:set') },
  ui: { set: call('ui:set') },
  files: { list: call('files:list') },
  sounds: {
    list: call('sounds:list'),
    load: call('sounds:load'),
    import: call('sounds:import'),
  },
  app: {
    quit: call('app:quit'),
    setFullscreen: call('app:setFullscreen'),
    info: call('app:info'),
    pendingNav: call('app:pendingNav'),
  },
  store: {
    featured: call('store:featured'),
    search: call('store:search'),
    details: call('store:details'),
    reviews: call('store:reviews'),
  },
  dashboard: { show: call('dashboard:show') },
  jellyfin: {
    status: call('jellyfin:status'),
    connect: call('jellyfin:connect'),
    disconnect: call('jellyfin:disconnect'),
    home: call('jellyfin:home'),
    library: call('jellyfin:library'),
    genres: call('jellyfin:genres'),
    markPlayed: call('jellyfin:markPlayed'),
    hideFromResume: call('jellyfin:hideFromResume'),
    details: call('jellyfin:details'),
    lyrics: call('jellyfin:lyrics'),
    seasons: call('jellyfin:seasons'),
    episodes: call('jellyfin:episodes'),
    tracks: call('jellyfin:tracks'),
    artists: call('jellyfin:artists'),
    playlists: call('jellyfin:playlists'),
    artistAlbums: call('jellyfin:artistAlbums'),
    artistTracks: call('jellyfin:artistTracks'),
    playlistTracks: call('jellyfin:playlistTracks'),
    search: call('jellyfin:search'),
    playback: call('jellyfin:playback'),
    report: call('jellyfin:report'),
  },
  home: { status: call('home:status') },
  downloads: {
    status: call('downloads:status'),
    enable: call('downloads:enable'),
    control: call('downloads:control'),
  },
  scraper: {
    setKey: call('scraper:setKey'),
    run: call('scraper:run'), candidates: call('scraper:candidates'), choose: call('scraper:choose') },
  storage: { info: call('storage:info') },
  bluetooth: {
    status: call('bt:status'), scan: call('bt:scan'), stopScan: call('bt:stopScan'), pair: call('bt:pair'),
    connect: call('bt:connect'), disconnect: call('bt:disconnect'), forget: call('bt:forget'), power: call('bt:power'),
  },
  apps: { games: call('apps:games'), openQuiver: call('apps:openQuiver'), installed: call('apps:installed'), add: call('apps:add'), remove: call('apps:remove'), move: call('apps:move') },
  achievements: { game: call('achievements:game'), totals: call('achievements:totals'), testToast: call('achievements:testToast') },
  retro: { status: call('retro:status'), signIn: call('retro:signIn'), signOut: call('retro:signOut'), sync: call('retro:sync'), game: call('retro:game') },
  youtube: {
    open: call('youtube:open'),
    signOut: call('youtube:signOut'),
  },
  friends: {
    list: call('friends:list'),
    refresh: call('friends:refresh'),
    open: call('friends:open'),
    sharedGames: call('friends:sharedGames'),
    compare: call('friends:compare'),
  },
  audio: {
    outputs: call('audio:outputs'),
    use: call('audio:use'),
    screens: call('audio:screens'),
  },
  boot: {
    list: call('boot:list'),
    add: call('boot:add'),
    remove: call('boot:remove'),
  },
  system: {
    status: call('system:status'),
    setVolume: call('system:setVolume'),
    displays: call('system:displays'),
    startScreen: call('system:startScreen'),
    keepAwake: call('system:keepAwake'),
    moveToScreen: call('system:moveToScreen'),
    power: call('system:power'),
    setAutostart: call('system:setAutostart'),
  },
  on(channel, handler) {
    const allowed = ['library:changed', 'launch:event', 'window:focus', 'system:batteries', 'app:notice', 'install:progress', 'scrape:progress', 'steam:downloads', 'dashboard:navigate', 'guide:open', 'friends:changed', 'friends:event'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => handler(payload));
  },
});
