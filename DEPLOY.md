# Liquid Board — Cloudflare deploy guide

একটা Cloudflare Worker-ই সব কিছু চালায়:

| অংশ | কোথায় |
|---|---|
| ওয়েবসাইট (index.html, cloud.js, fonts, backgrounds) | Workers static assets (`web-dist/`) |
| API: অ্যাকাউন্ট, সেশন, বোর্ড সিঙ্ক, আপডেট পলিসি | `server/src/*.js` → `/api/*` |
| ডেটাবেস: ইউজার, সেশন, বোর্ড, রিলিজ পলিসি | **D1** (`server/migrations/`) |
| ডেস্কটপ ইনস্টলার + `latest.yml` (অটো-আপডেট) | **R2** bucket → `/updates/*` |

ধাপগুলো একবারই করতে হবে। সব কমান্ড প্রজেক্ট ফোল্ডার থেকে চালাতে হবে।

---

## ১. লগইন আর ডিপেনডেন্সি

```powershell
npm install
npx wrangler login
```

## ২. D1 ডেটাবেস

```powershell
npx wrangler d1 create liquid-board
```

যে `database_id` আসবে, সেটা `wrangler.toml`-এর `REPLACE_WITH_YOUR_D1_DATABASE_ID`-এর জায়গায় বসাও। তারপর টেবিলগুলো বানাও:

```powershell
npm run db:migrate
```

## ৩. R2 bucket (ডেস্কটপ আপডেটের জন্য)

```powershell
npx wrangler r2 bucket create liquid-board-updates
```

R2 এখনই চালু করতে না চাইলে `wrangler.toml`-এর `[[r2_buckets]]` ব্লকটা comment করে রাখো। বাকি সব চলবে, শুধু `/updates/` 404 দেবে।

## ৪. Secrets

```powershell
npx wrangler secret put ADMIN_TOKEN
```

যেকোনো লম্বা random string দাও (কমপক্ষে ২৪ অক্ষর)। এটা দিয়েই ডেস্কটপ রিলিজ পাবলিশ করা হয়, তাই কাউকে দিও না।

**Continue with Google** (ঐচ্ছিক, কিন্তু রেকমেন্ডেড):

1. <https://console.cloud.google.com/> → **APIs & Services → OAuth consent screen**-এ অ্যাপের নাম, লোগো আর সাপোর্ট ইমেইল দাও। Scope: `openid`, `email`, `profile`।
2. **Credentials → Create credentials → OAuth client ID → Web application**।
3. **Authorized redirect URIs**:
   - `https://<তোমার-ডোমেইন>/api/auth/google/callback`
   - লোকাল টেস্টের জন্য: `http://localhost:8787/api/auth/google/callback`
4. তারপর:

```powershell
npx wrangler secret put GOOGLE_CLIENT_ID
```

```powershell
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

ডেস্কটপ অ্যাপের জন্য আলাদা Google client লাগবে না। অ্যাপ সিস্টেম ব্রাউজারে লগইন খোলে, আর লগইন শেষ হলে Worker থেকে টোকেন নিয়ে আসে।

**পাসওয়ার্ড রিসেট আর ইমেইল ভেরিফিকেশন** (ঐচ্ছিক, [Resend](https://resend.com) দিয়ে): ডোমেইন ভেরিফাই করো, `wrangler.toml`-এ `MAIL_FROM` সেট করো, তারপর:

```powershell
npx wrangler secret put RESEND_API_KEY
```

এগুলো সেট না থাকলে "পাসওয়ার্ড ভুলে গেছেন?" লিংকটা দেখাবে না।

## ৫. Deploy

```powershell
npm run deploy
```

এটা `web-dist/` বানায়, তারপর `wrangler deploy` চালায়। প্রথমবার ডিপ্লয়ের পর `https://liquid-board.<subdomain>.workers.dev` পাবে। নিজের ডোমেইন লাগাতে চাইলে: Cloudflare dashboard → Workers → liquid-board → **Settings → Domains & Routes → Add custom domain**।

তারপর:

- `wrangler.toml`-এ `PUBLIC_URL = "https://তোমার-ডোমেইন"` বসিয়ে আবার `npm run deploy` করো।
- `app.config.json`-এ `apiBase` আর `updatesUrl` বসাও। এটা ডেস্কটপ অ্যাপের ভেতরে যায়, তাই এরপর ডেস্কটপ build করতে হবে।

চেক করো: `https://তোমার-ডোমেইন/api/health` খুললে `{"ok":true,...}` আসার কথা।

---

## লোকাল ডেভেলপমেন্ট

`.dev.vars` ফাইল বানাও (git-এ যায় না):

```
ADMIN_TOKEN=local-dev-admin-token-0123456789abcdef
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

```powershell
npm run db:migrate:local
```

```powershell
npm run dev:web
```

এরপর <http://localhost:8787> খোলো। ডেস্কটপ অ্যাপকে লোকাল সার্ভারে চালাতে:

```powershell
$env:LB_API_BASE="http://localhost:8787"; npm start
```

API টেস্ট (৩৭টা চেক: auth, সিঙ্ক, কনফ্লিক্ট, বড় বোর্ড, আপডেট গেট):

```powershell
node scripts/api-smoke-test.mjs http://localhost:8787 local-dev-admin-token-0123456789abcdef
```

---

## ডেস্কটপ আপডেট রিলিজ করা (forced update)

1. `package.json`-এ `"version"` বাড়াও, যেমন `0.1.0-beta.1` থেকে `0.2.0`।
2. Build করো:

```powershell
npm run build:win
```

3. রিলিজ করো (ইনস্টলার R2-তে আপলোড হয়, তারপর API-তে নতুন ভার্সন সেট হয়):

```powershell
$env:ADMIN_TOKEN="তোমার-admin-token"; npm run release -- --notes "নতুন কী এসেছে"
```

এরপর যা হয়:

- **ডিফল্ট হলো forced।** পুরনো ভার্সনের অ্যাপ খুললে বোর্ড দেখায় না। লোগোসহ একটা আপডেট উইন্ডো আসে, তাতে **আপডেট করুন** বাটন থাকে। বাটনে চাপলে ইনস্টলার ডাউনলোড হয়, নিজে নিজে ইনস্টল হয়, আর অ্যাপ আবার চালু হয়। উইন্ডো বন্ধ করলে অ্যাপও বন্ধ হয়ে যায়।
- অ্যাপ চালু অবস্থায় থাকলেও প্রতি ৩০ মিনিটে চেক করে। তাছাড়া পুরনো অ্যাপ API-তে কোনো রিকোয়েস্ট পাঠালে সার্ভার `426` দেয়, আর সাথে সাথে আপডেট উইন্ডো চলে আসে। তাই পুরনো অ্যাপ সিঙ্কও করতে পারে না।
- জোর না করে শুধু জানাতে চাইলে `--optional` দাও। তখন উইন্ডোতে **পরে** বাটনও থাকবে।
- নির্দিষ্ট একটা ভার্সনের নিচের সবাইকে ব্লক করতে চাইলে: `--min 0.2.0`।
- `--url https://...` দিলে অটো-আপডেট না চললে সেই ডাউনলোড পেজ খুলবে।
- অফলাইনে অ্যাপ চলবে (লোকাল বোর্ড), অনলাইনে এলেই আবার চেক হবে।

**macOS নোট:** macOS শুধু code-signed অ্যাপেই অটো-আপডেট বসায়। Apple Developer ID দিয়ে সাইন না করা পর্যন্ত Mac ইউজারদের আপডেট উইন্ডোতে "ডাউনলোড পেজ খুলুন" আসবে, তাই `--url` দিয়ে রাখো। Windows-এ সাইন ছাড়াও অটো-আপডেট চলে, তবে প্রথমবার ইনস্টলের সময় SmartScreen সতর্কতা দেখাবে।

### GitHub থেকে Windows + Mac একসাথে রিলিজ (রেকমেন্ডেড)

Mac build শুধু Mac-এ বানানো যায়, তাই দুইটাই GitHub Actions করে ([.github/workflows/desktop-release.yml](.github/workflows/desktop-release.yml))।

একবারের সেটআপ: রিপো → **Settings → Secrets and variables → Actions → New repository secret**, তিনটা secret দাও:

| Secret | কোথা থেকে |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → Create Token → **Custom token**, permission: *Account → Workers R2 Storage → Edit* |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard-এর ডানদিকে "Account ID" |
| `ADMIN_TOKEN` | Worker-এ যে `ADMIN_TOKEN` secret দিয়েছিলে, একই মান |

প্রতিবার রিলিজ:
1. `package.json`-এ `"version"` বাড়িয়ে push করো।
2. GitHub → **Actions → Desktop release → Run workflow** চাপো (notes লিখে দিতে পারো)। অথবা একটা tag push করো, যেমন `v0.3.0`।
3. ১০–১৫ মিনিট পর installer-গুলো R2-তে চলে যাবে, `/download` পেজে দেখাবে, আর পুরনো অ্যাপগুলোতে আপডেট পপ আপ আসবে।

---

## টিম, শেয়ার আর রিয়েল-টাইম

- **Account পেজ** (মেনুতে নাম বা ছবিতে ক্লিক): নিজের সব বোর্ড, টিম, প্রোফাইল, কোন কোন ডিভাইসে লগইন আছে।
- **শেয়ার:** বোর্ডের শেয়ার বাটন থেকে ইমেইল দিয়ে **শুধু দেখতে পারবে** বা **এডিট করতে পারবে** হিসেবে দেওয়া যায়। যার অ্যাকাউন্ট এখনো নেই, সে ওই ইমেইল দিয়ে সাইন আপ করলেই অ্যাক্সেস পেয়ে যায়।
- **টিম / অর্গানাইজেশন:** owner, admin (সদস্য আর বোর্ড ম্যানেজ), member (এডিট), viewer (শুধু দেখা)। টিমের বোর্ড টিমের সবাই পায়। নিজের বোর্ড শেয়ার মেনু থেকে টিমে সরানো যায়।
- **রিয়েল-টাইম:** একই বোর্ড যারা খুলে রেখেছে, তারা উপরে একে অপরের avatar দেখে, মাউস কার্সর দেখে (নাম আর রঙসহ), কেউ কার্ড টানলে সেটা সবার স্ক্রিনে সাথে সাথে নড়ে, আর কেউ কিছু সিলেক্ট করলে তার নাম কার্ডের ওপর দেখায়। Avatar-এ ক্লিক করলে তার কার্সরের কাছে চলে যাওয়া যায়।
  - চলে প্রতিটা বোর্ডের জন্য একটা Cloudflare **Durable Object** (`BoardRoom`, [server/src/room.js](server/src/room.js)) দিয়ে, WebSocket-এ। `wrangler.toml`-এ আছে, deploy-এর সময় নিজে থেকেই তৈরি হয়, dashboard-এ কিছু করতে হয় না।
  - নেটওয়ার্কে দেরি বা প্যাকেট হারালেও যাতে কাঁপাকাঁপি না হয়, গেমের মতো ~৯০ ms পেছনে interpolation আর দেরি হলে ১৫০ ms পর্যন্ত prediction (dead reckoning) করা হয়। পরীক্ষা: `node scripts/live-smoothing-test.mjs`।
  - কেউ সেভ করলে সার্ভার রুমে খবর দেয়, বাকিরা সাথে সাথে নতুন ভার্সন নিয়ে নেয়। দুইজন একই সময়ে **আলাদা কার্ড** এডিট করলে দুইজনেরটাই থাকে (কার্ড ধরে ধরে merge হয়)। একই কার্ড দুইজন একসাথে বদলালে শেষে যে সেভ করে তারটা থাকে।
  - Viewer-রা কার্সর দেখাতে পারে, কিন্তু কিছু সরাতে পারে না। কারো অ্যাক্সেস সরালে বা বোর্ড মুছলে তার লাইভ সংযোগও সাথে সাথে কেটে যায়।
- **ডেটাবেস migration:** টিম আর শেয়ারের জন্য `server/migrations/0002_sharing_teams.sql`। নতুন migration যোগ হলে deploy-এর আগে চালাও:

```powershell
npm run db:migrate
```

---

## সিঙ্ক কীভাবে কাজ করে

- **Local-first:** বোর্ড আগে ডিভাইসে সেভ হয় (ব্রাউজারে localStorage, ডেস্কটপে ফাইল), তারপর ২–৩ সেকেন্ডের মধ্যে সার্ভারে যায়। ইন্টারনেট না থাকলেও কাজ চলে।
- সাইন ইন ছাড়াও অ্যাপ চলে (guest)। সাইন ইন করলে ডিভাইসের guest বোর্ডগুলো অ্যাকাউন্টে যোগ হয়ে যায়।
- প্রতিটা বোর্ডের একটা `rev` নম্বর থাকে। দুই ডিভাইস একই বোর্ড অফলাইনে এডিট করলে নতুন এডিটটা বোর্ডে থাকে, আর অন্যটা **"(কনফ্লিক্ট কপি)"** নামে আলাদা বোর্ড হিসেবে রাখা হয়। কিছুই হারায় না।
- খোলা বোর্ড অন্য ডিভাইসে বদলালে রিলোড ছাড়াই আপডেট হয়ে যায়। তুমি টাইপ বা ড্র্যাগ করতে থাকলে সেটা শেষ হওয়া পর্যন্ত অপেক্ষা করে।
- এক ডিভাইসে মোছা বোর্ড অন্য ডিভাইস থেকেও মুছে যায়।
- সাইন আউট করলে ওই অ্যাকাউন্টের বোর্ডগুলো ডিভাইস থেকে সরে যায় (শেয়ার করা কম্পিউটারের জন্য)। আবার সাইন ইন করলে ফিরে আসে।
- পেস্ট করা ছবি বোর্ডের ভেতরেই থাকে। বড় বোর্ড D1-এ কয়েকটা row-তে ভাগ করে রাখা হয়। সর্বোচ্চ সাইজ `MAX_BOARD_MB` (ডিফল্ট ২৫ MB)।

## সিকিউরিটি এক নজরে

- পাসওয়ার্ড: PBKDF2-SHA256, ১,০০,০০০ iteration, প্রতিটার আলাদা salt।
- সেশন টোকেন random, আর D1-এ শুধু তার SHA-256 রাখা হয়। ওয়েবে HttpOnly + Secure + SameSite cookie, ডেস্কটপে OS keychain দিয়ে এনক্রিপ্ট করা ফাইল (`safeStorage`)।
- ভুল পাসওয়ার্ড ৮ বার দিলে ১৫ মিনিট লক। CSRF ঠেকাতে custom header আর Origin চেক হয়।
- Google লগইন PKCE + state দিয়ে হয়। একই ইমেইলের পুরনো, ভেরিফাই না করা পাসওয়ার্ড-অ্যাকাউন্ট থাকলে সেটার পাসওয়ার্ড বাতিল হয়ে যায়, যাতে অন্য কেউ আগে থেকে ইমেইল দখল করে রাখতে না পারে।
- `DELETE /api/auth/me` দিয়ে অ্যাকাউন্ট আর সব বোর্ড মুছে ফেলা যায়।

## API রেফারেন্স (সংক্ষেপে)

| Method | Path | কাজ |
|---|---|---|
| GET | `/api/config` | Google বা রিসেট চালু আছে কিনা |
| POST | `/api/auth/register` · `/login` · `/logout` | ইমেইল-পাসওয়ার্ড |
| GET/PATCH/DELETE | `/api/auth/me` | প্রোফাইল দেখা, নাম বদলানো, অ্যাকাউন্ট মোছা |
| GET | `/api/auth/google/start` | Google লগইন (ওয়েব: `?redirect=/`, ডেস্কটপ: `?desktop=<hash>`) |
| POST | `/api/auth/desktop/poll` | ডেস্কটপ Google লগইনের টোকেন নেওয়া |
| POST | `/api/auth/password/change` · `/forgot` · `/reset` | পাসওয়ার্ড |
| GET | `/api/boards?since=` | বোর্ড লিস্ট (since দিলে শুধু বদলানোগুলো, মোছাসহ) |
| GET/PUT/DELETE | `/api/boards/:id` | বোর্ড পড়া / লেখা (`baseRev` লাগে) / মোছা |
| GET | `/api/app/version?platform=&version=` | ডেস্কটপ আপডেট পলিসি |
| POST | `/api/admin/releases` | রিলিজ পাবলিশ (`Bearer ADMIN_TOKEN`) |

সব write রিকোয়েস্টে `X-LB-Client` header লাগে (`web` অথবা `desktop/<version>/<platform>`)।
