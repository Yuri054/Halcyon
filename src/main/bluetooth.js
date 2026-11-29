'use strict';
// Bluetooth for controllers, through BlueZ's bluetoothctl: what's known and connected, looking
// for new devices, and pairing them properly. A pad must end up *bonded* (a link key saved), or
// BlueZ refuses its controller connection ("Rejected connection from !bonded device") and no
// gamepad ever appears, so pairing checks for that and says so when it doesn't happen.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const PAD_HINT = /controller|gamepad|xbox|dualsense|dualshock|playstation|nintendo|pro con|joy-?con|8bitdo|stadia|steam|gamesir|wireless pad/i;
const DRY = Boolean(process.env.HALCYON_DRY_RUN);
const MAC = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i;

const clean = (s) => String(s || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');

function ctl(args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    execFile('bluetoothctl', args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: clean(stdout) + clean(stderr), missing: err && err.code === 'ENOENT' });
    });
  });
}

/** The adapter: { present, powered, name } */
async function adapter() {
  const r = await ctl(['show']);
  if (r.missing) return { present: false, powered: false, error: 'BlueZ (bluetoothctl) is not installed.' };
  if (!/Controller [0-9A-F:]{17}/i.test(r.out)) return { present: false, powered: false, error: 'No Bluetooth adapter found.' };
  return { present: true, powered: /Powered:\s*yes/i.test(r.out), name: (/Alias:\s*(.+)/.exec(r.out) || [])[1] || 'Bluetooth' };
}

/** Battery from the kernel for pads that report it there (keyed by the pad's address). */
function kernelBattery(mac) {
  const root = '/sys/class/power_supply';
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return null; }
  const dir = dirs.find((d) => d.toLowerCase().includes(mac.toLowerCase()));
  if (!dir) return null;
  const read = (n) => { try { return fs.readFileSync(path.join(root, dir, n), 'utf8').trim(); } catch { return ''; } };
  const cap = read('capacity');
  const pct = cap !== '' ? Number(cap) : ({ Full: 100, High: 75, Normal: 50, Low: 20, Critical: 5 })[read('capacity_level')];
  return pct == null || Number.isNaN(pct) ? null : { percent: pct, charging: read('status') === 'Charging' };
}

async function info(mac) {
  const r = await ctl(['info', mac]);
  const get = (k) => (new RegExp(`^\\s*${k}:\\s*(.+)$`, 'mi').exec(r.out) || [])[1] || '';
  const yes = (k) => /yes/i.test(get(k));
  const name = get('Alias') || get('Name') || mac;
  const icon = get('Icon');
  const batt = /Battery Percentage:\s*0x[0-9a-f]+\s*\((\d+)\)/i.exec(r.out);
  const kb = kernelBattery(mac);
  return {
    mac, name, icon,
    pad: icon === 'input-gaming' || PAD_HINT.test(name),
    paired: yes('Paired'), bonded: yes('Bonded'), trusted: yes('Trusted'), connected: yes('Connected'), blocked: yes('Blocked'),
    battery: kb ? kb.percent : batt ? Number(batt[1]) : null, charging: kb ? kb.charging : false,
    rssi: Number((/RSSI:\s*(?:0x[0-9a-f]+\s*\()?(-?\d+)/i.exec(r.out) || [])[1]) || null,
  };
}

/** Every device BlueZ knows about (paired, and any found while looking). */
async function devices() {
  const r = await ctl(['devices']);
  const macs = [...new Set(r.out.split('\n').map((l) => (/^Device\s+([0-9A-F:]{17})/i.exec(l) || [])[1]).filter(Boolean))];
  return Promise.all(macs.map(info));
}

async function status() {
  const a = await adapter();
  if (!a.present) return { ok: true, adapter: a, devices: [], scanning: Boolean(scanner) };
  return { ok: true, adapter: a, devices: await devices(), scanning: Boolean(scanner) };
}

// ---- looking for new devices: a scan that runs for a while (or until stopped)
let scanner = null;
async function startScan(seconds = 60) {
  if (scanner) return { ok: true };
  const a = await adapter();
  if (!a.present) return { ok: false, error: a.error };
  if (!a.powered) await ctl(['power', 'on']);
  scanner = spawn('bluetoothctl', ['--timeout', String(Math.max(5, Math.min(180, seconds))), 'scan', 'on'], { stdio: 'ignore' });
  const me = scanner;
  me.on('exit', () => { if (scanner === me) scanner = null; });
  return { ok: true };
}
function stopScan() {
  if (scanner) { try { scanner.kill(); } catch { /* gone */ } scanner = null; }
  return { ok: true };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Pair a device properly: pair, trust (so it reconnects by itself), connect, then check it
 * bonded. A pad that paired without bonding is removed again and reported, since BlueZ will
 * refuse it as a controller.
 */
async function pair(mac) {
  if (!MAC.test(mac)) return { ok: false, error: 'Not a Bluetooth address.' };
  if (DRY) { console.log('[dry-run] would pair', mac); return { ok: true, dryRun: true }; }
  const before = await info(mac);
  if (!before.paired) {
    const p = await ctl(['pair', mac], 30000);
    if (!/Pairing successful|AlreadyExists/i.test(p.out)) {
      const why = (/Failed to pair: (\S+)/i.exec(p.out) || [])[1] || '';
      return { ok: false, error: why ? `Pairing failed (${why.replace(/^org\.bluez\.Error\./, '')}). Put the controller back in pairing mode and try again.` : 'The controller didn’t answer. Put it back in pairing mode and try again.' };
    }
  }
  await ctl(['trust', mac]);
  await ctl(['connect', mac], 15000);
  await wait(1500);
  const after = await info(mac);
  if (after.paired && !after.bonded) {
    await ctl(['remove', mac]);
    return { ok: false, notBonded: true, error: 'It paired but didn’t save a key (bond), so Linux would refuse it as a controller. It has been removed: put it in pairing mode and try once more.' };
  }
  return { ok: true, device: after };
}

async function connect(mac) {
  if (!MAC.test(mac)) return { ok: false, error: 'Not a Bluetooth address.' };
  if (DRY) { console.log('[dry-run] would connect', mac); return { ok: true, dryRun: true }; }
  const r = await ctl(['connect', mac], 15000);
  return /Connection successful/i.test(r.out) ? { ok: true } : { ok: false, error: 'It didn’t connect. Turn the controller on (press its home button) and try again.' };
}
async function disconnect(mac) {
  if (!MAC.test(mac)) return { ok: false, error: 'Not a Bluetooth address.' };
  if (DRY) { console.log('[dry-run] would disconnect', mac); return { ok: true, dryRun: true }; }
  const r = await ctl(['disconnect', mac], 10000);
  return { ok: /Successful disconnected|not connected/i.test(r.out) || r.ok };
}
async function forget(mac) {
  if (!MAC.test(mac)) return { ok: false, error: 'Not a Bluetooth address.' };
  if (DRY) { console.log('[dry-run] would remove', mac); return { ok: true, dryRun: true }; }
  const r = await ctl(['remove', mac], 10000);
  return { ok: /removed/i.test(r.out) || r.ok };
}
async function power(on) {
  if (DRY) { console.log('[dry-run] would turn Bluetooth', on ? 'on' : 'off'); return { ok: true, dryRun: true }; }
  const r = await ctl(['power', on ? 'on' : 'off']);
  return { ok: /succeeded/i.test(r.out) || r.ok, error: r.ok ? null : 'Bluetooth couldn’t be switched. It may be blocked (rfkill).' };
}

module.exports = { status, startScan, stopScan, pair, connect, disconnect, forget, power };
