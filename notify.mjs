// Runs on GitHub every 15 minutes and sends the dinner notifications that are due.
// This log is public: never print names, dishes, links or addresses here.
import crypto from 'node:crypto';
const b64 = b => Buffer.from(b).toString('base64url');
const un64 = s => Buffer.from(String(s), 'base64url');
const SITE = 'https://reereaper.github.io/Dinner/';
const HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

let link = (process.env.SYNC_LINK || '').trim();
if (!link) { console.log('The SYNC_LINK secret is not set yet.'); process.exit(0); }
try { // same tidy-up as the app
  const u = new URL(link);
  if (/(firebaseio\.com|firebasedatabase\.app)$/.test(u.hostname) && !u.pathname.endsWith('.json')) u.pathname = (u.pathname.replace(/\/+$/, '') || '/dinner') + '.json';
  link = u.href;
} catch { console.log('SYNC_LINK is not a full link.'); process.exit(1); }

// The signing key is worked out from the private sync link, so there is only one secret to keep.
const ec = crypto.createECDH('prime256v1');
ec.setPrivateKey(Buffer.from(crypto.hkdfSync('sha256', link, 'our-big-dinner', 'signing-key', 32)));
const pub = ec.getPublicKey(), PUB = b64(pub);
const signKey = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: b64(Buffer.concat([Buffer.alloc(32), ec.getPrivateKey()]).subarray(-32)), x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } });

function encrypt(text, sub) { // RFC 8291
  const theirs = un64(sub.p), auth = un64(sub.a), salt = crypto.randomBytes(16), me = crypto.createECDH('prime256v1'), mine = me.generateKeys();
  const ikm = Buffer.from(crypto.hkdfSync('sha256', me.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine]), 32));
  const key = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const c = crypto.createCipheriv('aes-128-gcm', key, nonce), body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([65]), mine, body]);
}
async function push(sub, msg) {
  const u = new URL(sub.e);
  if (u.protocol !== 'https:' || !HOSTS.test(u.hostname)) return 'gone';
  const head = b64('{"typ":"JWT","alg":"ES256"}') + '.' + b64(JSON.stringify({ aud: u.origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: SITE }));
  const jwt = head + '.' + b64(crypto.sign('sha256', Buffer.from(head), { key: signKey, dsaEncoding: 'ieee-p1363' }));
  const r = await fetch(sub.e, { method: 'POST', headers: { TTL: '43200', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: `vapid t=${jwt}, k=${PUB}` }, body: encrypt(JSON.stringify(msg), sub), signal: AbortSignal.timeout(20000) });
  console.log('Push service answered', r.status);
  return r.ok ? 'ok' : r.status === 404 || r.status === 410 ? 'gone' : 'fail';
}

async function load() {
  const r = await fetch(link, { headers: { 'X-Firebase-ETag': 'true' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('Reading the shared calendar failed: ' + r.status);
  let v = await r.json(); if (typeof v === 'string') v = JSON.parse(v);
  return { etag: r.headers.get('etag'), v };
}
const first = await load();
if (first.v?.v !== 2 || typeof first.v.d !== 'object') { console.log('No shared calendar yet.'); process.exit(0); }
const D = first.v.d, get = k => Array.isArray(D[k]) ? D[k][0] : undefined, changes = {};
const set = (k, v) => { changes[k] = v; };

// Same dates as the app, in UK time
const DAY = 864e5, FIRST = Date.UTC(2027, 0, 7) / DAY, AHEAD = 5;
const now = new Date(process.env.TEST_NOW || Date.now());
const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, +x.value]));
const today = Date.UTC(p.year, p.month - 1, p.day) / DAY, hour = p.hour;
const k = Math.max(0, Math.ceil((today - FIRST) / 14)), date = FIRST + k * 14, who = k % 2;
const name = i => String(get('name' + i) || 'Cook ' + (i + 1)), pick = get('pick:' + k);
const subs = Object.keys(D).filter(x => x.startsWith('sub:') && get(x)?.e);
const gone = new Set();

async function tell(flag, value, people, msg) {
  if (get(flag) === value) return;
  let ok = 0;
  for (const s of subs) {
    if (gone.has(s) || !(people === 'all' || get(s).w === 'shared' || get(s).w === String(people))) continue;
    let r = 'fail'; try { r = await push(get(s), msg); } catch { console.log('A push failed'); }
    if (r === 'ok') ok++; if (r === 'gone') { gone.add(s); set(s, null); }
  }
  if (ok) set(flag, value);
}
if (get('pub') !== PUB) set('pub', PUB);
for (const s of subs) if (get('hi:' + s.slice(4)) !== get(s).e.slice(-24)) { // one welcome per device
  let r = 'fail'; try { r = await push(get(s), { title: 'Notifications are on', body: 'Tap to open Our big dinner.', tag: 'hi' }); } catch { console.log('A push failed'); }
  if (r === 'ok') set('hi:' + s.slice(4), get(s).e.slice(-24)); if (r === 'gone') { gone.add(s); set(s, null); }
}
const test = process.env.TEST_FOR; // a practice message, only when started by hand
if (test === '0' || test === '1') for (const s of subs) if (!gone.has(s) && get(s).w === test) {
  try { await push(get(s), { title: name(+test) + ', pick our dinner', body: 'This is only a test. Tap to try it.', tag: 'try', go: 'try' }); } catch { console.log('A push failed'); }
}
const awake = hour >= 9 && hour < 22;
if (awake && today >= date - AHEAD && today < date && !pick) await tell('sent:' + k + ':ask', true, who, { title: name(who) + ', pick our dinner', body: 'Tap to choose the next big dinner.', tag: 'ask' });
if (awake && pick && (today < date || get('sent:' + k + ':day') === true)) await tell('sent:' + k + ':pick', pick, 1 - who, { title: name(who) + ' chose ' + pick, body: 'Tap to see the shopping list.', tag: 'pick' });
if (awake && today === date) await tell('sent:' + k + ':day', true, 'all', { title: 'Big dinner tonight' + (pick ? ': ' + pick : ''), body: pick ? 'Tap to see the shopping list.' : 'No dish chosen yet. Tap to choose.', tag: 'day' });

if (pick && changes['sent:' + k + ':day']) set('sent:' + k + ':pick', pick); // the dinner day message already named the dish

// Save, without overwriting anything a phone changed in the meantime
if (Object.keys(changes).length) for (let i = 0, cur = first; ; i++) {
  if (i) cur = await load();
  const d = { ...cur.v.d };
  for (const c in changes) {
    if (c.startsWith('sub:') && d[c]?.[0]?.e !== D[c]?.[0]?.e) continue; // the phone has signed up again
    d[c] = [changes[c], Math.max(Date.now(), (d[c]?.[1] || 0) + 1)];
  }
  const r = await fetch(link, { method: 'PUT', headers: cur.etag ? { 'if-match': cur.etag } : {}, body: JSON.stringify(JSON.stringify({ v: 2, d })), signal: AbortSignal.timeout(20000) });
  if (r.ok) break;
  if (r.status !== 412 || i > 4) throw new Error('Saving failed: ' + r.status);
}
console.log('Done. Devices:', subs.length - gone.size);
