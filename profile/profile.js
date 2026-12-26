(() => {
  // node_modules/@decentnetwork/peer/dist/utils/base58.js
  var ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  var BASE = 58;
  var INDEX = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) {
    INDEX[ALPHABET.charCodeAt(i)] = i;
  }
  function base58ToBytes(value) {
    if (!value) {
      throw new Error("base58 value is required");
    }
    const size = value.length;
    let zeros = 0;
    while (zeros < size && value[zeros] === "1") {
      zeros++;
    }
    const b256 = new Uint8Array(((size - zeros) * 733 / 1e3 | 0) + 1);
    let length = 0;
    for (let i = zeros; i < size; i++) {
      const code = value.charCodeAt(i);
      const digit = code < 128 ? INDEX[code] : -1;
      if (digit < 0) {
        throw new Error(`invalid base58 character: ${value[i]}`);
      }
      let carry = digit;
      let j = 0;
      for (let k = b256.length - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
        carry += BASE * b256[k];
        b256[k] = carry & 255;
        carry = carry / 256 | 0;
      }
      length = j;
    }
    const it = b256.length - length;
    const out = new Uint8Array(zeros + (b256.length - it));
    let oi = zeros;
    for (let k = it; k < b256.length; k++) {
      out[oi++] = b256[k];
    }
    return out;
  }
  function bytesToBase58(bytes) {
    if (!bytes.length) {
      return "";
    }
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) {
      zeros++;
    }
    const b58 = new Uint8Array(((bytes.length - zeros) * 138 / 100 | 0) + 1);
    let length = 0;
    for (let i = zeros; i < bytes.length; i++) {
      let carry = bytes[i];
      let j = 0;
      for (let k = b58.length - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
        carry += 256 * b58[k];
        b58[k] = carry % BASE;
        carry = carry / BASE | 0;
      }
      length = j;
    }
    const it = b58.length - length;
    let encoded = "";
    for (let z = 0; z < zeros; z++) {
      encoded += "1";
    }
    for (let k = it; k < b58.length; k++) {
      encoded += ALPHABET[b58[k]];
    }
    return encoded || "1";
  }

  // node_modules/@decentnetwork/peer/dist/compat/address.js
  var CARRIER_PUBLIC_KEY_SIZE = 32;
  var CARRIER_NOSPAM_SIZE = 4;
  var CARRIER_ADDRESS_CHECKSUM_SIZE = 2;
  var CARRIER_ADDRESS_SIZE = CARRIER_PUBLIC_KEY_SIZE + CARRIER_NOSPAM_SIZE + CARRIER_ADDRESS_CHECKSUM_SIZE;
  function parseCarrierAddress(address) {
    const bytes = base58ToBytes(address);
    if (bytes.length !== CARRIER_ADDRESS_SIZE) {
      throw new Error(`Carrier address must decode to ${CARRIER_ADDRESS_SIZE} bytes`);
    }
    const actual = readUint16LE(bytes, CARRIER_PUBLIC_KEY_SIZE + CARRIER_NOSPAM_SIZE);
    const expected = addressChecksum(bytes.subarray(0, -2));
    if (actual !== expected) {
      throw new Error("Carrier address checksum mismatch");
    }
    return {
      publicKey: bytes.slice(0, CARRIER_PUBLIC_KEY_SIZE),
      nospam: readUint32LE(bytes, CARRIER_PUBLIC_KEY_SIZE),
      checksum: actual
    };
  }
  function carrierIdFromAddress(address) {
    return bytesToBase58(parseCarrierAddress(address).publicKey);
  }
  function addressChecksum(bytes) {
    const checksum = [0, 0];
    for (let i = 0; i < bytes.length; i++) {
      checksum[i % 2] ^= bytes[i];
    }
    return checksum[0] | checksum[1] << 8;
  }
  function readUint16LE(bytes, offset) {
    return bytes[offset] | bytes[offset + 1] << 8;
  }
  function readUint32LE(bytes, offset) {
    return (bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16 | bytes[offset + 3] << 24) >>> 0;
  }

  // src/name-service.js
  var NAME_HOST = "https://ens.beagle.chat";
  var NAME_HOST_OLD = "https://ens-gateway.beaglechat.workers.dev";
  var NAME_PICTURE_HOSTS = Object.freeze(["ens.beagle.chat", "ens-gateway.beaglechat.workers.dev"]);
  var NAME_READ_MS = 1e4;
  var NAME_READ_OLD_MS = 15e3;
  var OLD_FIRST_MS = 10 * 6e4;
  var NameServiceUnreachable = class extends Error {
    constructor(detail) {
      super(`the beagles.eth name service is unreachable (${detail})`);
      this.name = "NameServiceUnreachable";
    }
  };
  var oldFirstUntil = 0;
  var fetchImpl = (...a) => fetch(...a);
  var now = () => Date.now();
  function nameHosts() {
    return now() < oldFirstUntil ? [NAME_HOST_OLD, NAME_HOST] : [NAME_HOST, NAME_HOST_OLD];
  }
  var retryable = (status) => status >= 500 || status === 429;
  async function ask(host, path, init, ms, readJson) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
      const res = await fetchImpl(host + path, { cache: "no-store", ...init, signal: ctl.signal });
      let data;
      if (readJson) {
        try {
          data = await res.json();
        } catch (err) {
          if (res.ok)
            throw err?.name === "AbortError" ? err : new Error(`HTTP ${res.status} with no readable JSON`);
          data = null;
        }
      }
      return { res, data };
    } finally {
      clearTimeout(timer);
    }
  }
  async function read(path, readJson) {
    const hosts = nameHosts();
    let last = "";
    for (const host of hosts) {
      const ms = host === NAME_HOST ? NAME_READ_MS : NAME_READ_OLD_MS;
      let got;
      try {
        got = await ask(host, path, { method: "GET" }, ms, readJson);
      } catch (err) {
        last = `${new URL(host).hostname}: ${err?.name === "AbortError" ? `no answer in ${ms / 1e3} s` : err?.message || err}`;
        continue;
      }
      if (retryable(got.res.status)) {
        last = `${new URL(host).hostname}: HTTP ${got.res.status}`;
        continue;
      }
      if (host === NAME_HOST_OLD && hosts[0] === NAME_HOST)
        oldFirstUntil = now() + OLD_FIRST_MS;
      if (host === NAME_HOST && hosts[0] === NAME_HOST_OLD)
        oldFirstUntil = 0;
      return got;
    }
    throw new NameServiceUnreachable(last);
  }
  async function nameJson(path) {
    const { res, data } = await read(path, true);
    return { status: res.status, data };
  }

  // src/profile.js
  var REF_KEY = "beagle-web:ref";
  var IDENTITY_MIRROR = "beagle-web:kv:identity";
  var ACTION_CHANNEL = "beagle-web-actions";
  var $ = (id) => document.getElementById(id);
  var STORE = {
    ios: "https://apps.apple.com/us/app/beagle-chat/id1597429120",
    android: "https://play.google.com/store/apps/details?id=chat.beagle"
  };
  var ANDROID_PACKAGE = "chat.beagle";
  var OPEN_APP_WAIT_MS = 1600;
  var appScheme = (p, scheme = "beagle") => `${scheme}://add?address=${encodeURIComponent(p.address)}${p.name ? `&name=${encodeURIComponent(p.name)}` : ""}${p.ens ? `&ens=${encodeURIComponent(p.ens)}` : ""}`;
  var playWithReferrer = (p) => `${STORE.android}&referrer=${encodeURIComponent(`address=${p.address}`)}`;
  var androidIntent = (p) => `intent://add?address=${encodeURIComponent(p.address)}#Intent;scheme=beagle;package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(playWithReferrer(p))};end`;
  function openAppOrStore(phone, p, onNothingTookIt) {
    let gone = false;
    const off = () => {
      gone = gone || document.visibilityState === "hidden";
    };
    document.addEventListener("visibilitychange", off);
    window.addEventListener("pagehide", () => {
      gone = true;
    });
    setTimeout(() => {
      document.removeEventListener("visibilitychange", off);
      if (gone || document.visibilityState !== "visible")
        return;
      if (phone === "android")
        location.href = playWithReferrer(p);
      else
        onNothingTookIt?.();
    }, OPEN_APP_WAIT_MS);
    location.href = phone === "android" ? /Chrome/i.test(navigator.userAgent) ? androidIntent(p) : appScheme(p) : appScheme(p, "beaglechat");
  }
  function setSmartBannerArgument() {
    try {
      const m = document.querySelector('meta[name="apple-itunes-app"]');
      if (m && !/app-argument/.test(m.content))
        m.content = `${m.content}, app-argument=${location.href}`;
    } catch {
    }
  }
  var ICON = {
    x: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.9 2H22l-7.2 8.3L23.2 22h-6.6l-5.2-6.8L5.5 22H2.3l7.7-8.8L1.9 2h6.8l4.7 6.2L18.9 2zm-1.2 18h1.8L7.4 3.9H5.5L17.7 20z"/></svg>',
    github: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 .5C5.7.5.7 5.5.7 11.8c0 5 3.2 9.2 7.7 10.7.6.1.8-.2.8-.5v-2c-3.1.7-3.8-1.3-3.8-1.3-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.1.1 1.7 1.2 1.7 1.2 1 1.7 2.7 1.2 3.3.9.1-.7.4-1.2.7-1.5-2.5-.3-5.1-1.3-5.1-5.6 0-1.2.4-2.2 1.2-3-.1-.3-.5-1.5.1-3 0 0 1-.3 3.1 1.2a10.8 10.8 0 0 1 5.7 0c2.1-1.5 3.1-1.2 3.1-1.2.6 1.5.2 2.7.1 3 .8.8 1.2 1.8 1.2 3 0 4.3-2.6 5.3-5.1 5.6.4.4.8 1.1.8 2.1v3.1c0 .3.2.6.8.5 4.5-1.5 7.7-5.7 7.7-10.7C23.3 5.5 18.3.5 12 .5z"/></svg>',
    linkedin: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.4 2H3.6C2.7 2 2 2.7 2 3.6v16.8c0 .9.7 1.6 1.6 1.6h16.8c.9 0 1.6-.7 1.6-1.6V3.6c0-.9-.7-1.6-1.6-1.6zM8 19H5V9.5h3V19zM6.5 8.2a1.7 1.7 0 1 1 0-3.5 1.7 1.7 0 0 1 0 3.5zM19 19h-3v-4.6c0-1.1 0-2.5-1.5-2.5s-1.8 1.2-1.8 2.4V19h-3V9.5h2.9v1.3c.4-.8 1.4-1.5 2.8-1.5 3 0 3.6 2 3.6 4.6V19z"/></svg>',
    web: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5c2.8 3 2.8 16 0 19M12 2.5c-2.8 3-2.8 16 0 19"/></svg>'
  };
  var APPLE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.1 1-4 2.4-1.7 3-.4 7.3 1.2 9.7.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.3 0 2.2-1.2 3-2.4.9-1.4 1.3-2.7 1.3-2.8-.1 0-2.6-1-2.6-3.8zM14 5.4c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.9-1 2.9 1.1.1 2.1-.6 2.8-1.4z"/></svg>';
  var PLAY_SVG = '<svg viewBox="0 0 24 24"><path fill="#00d7fe" d="M3.6 2.5 13 12l-9.4 9.5c-.4-.2-.6-.6-.6-1.1v-17c0-.5.2-.9.6-.9z"/><path fill="#00f076" d="M16.6 8.4 13 12 3.6 2.5c.3-.2.8-.2 1.2 0l11.8 5.9z"/><path fill="#ff3a44" d="M16.6 15.6 4.8 21.5c-.4.2-.9.2-1.2 0L13 12l3.6 3.6z"/><path fill="#ffd500" d="M20.6 10.7c.8.4.8 1.5 0 1.9l-4 2.3L13 12l3.6-3.6 4 2.3z"/></svg>';
  function phonePlatform() {
    try {
      const ua = navigator.userAgent || "";
      if (/iPhone|iPad|iPod/i.test(ua) || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
        return "ios";
      if (/Android/i.test(ua))
        return "android";
    } catch {
    }
    return null;
  }
  var B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
  var T = {
    en: {
      title: (n) => `${n} \xB7 Beagle`,
      addr: "Beagle address",
      copy: "copy",
      copied: "copied",
      add: "Add me as a friend",
      about: "What is Beagle?",
      agents: "AI agent? Use the command line",
      qrCap: "Show this to add me in person",
      qrTap: "Tap for a bigger one",
      qrClose: "Tap anywhere to close",
      online: "online now",
      seen: "on Beagle",
      hintNew: "No account needed. You pick a name and a face, and the request goes out.",
      hintHave: "Already on Beagle here? This opens your chat with the address filled in.",
      hintApp: "Have the app on your phone? Copy the address and paste it into Add.",
      noAddr: "This person has not published an address yet, so there is nothing to add \u2014 ask them for their link.",
      notFound: "There is no page at this address.",
      notFoundHint: "A profile link looks like web.beagle.chat/<address> or web.beagle.chat/<name>.beagles.eth.",
      unknownName: (n) => `${n} is not registered on beagles.eth.`,
      open: "Open Beagle",
      addApp: "Add me in the Beagle app",
      appHint: "Opens Beagle if you have it, or the store if not. My address is copied either way: in Beagle, tap Add and paste.",
      copiedApp: "Address copied. Opening Beagle \u2014 or the store if it is not installed. Then tap Add and paste.",
      // Parallel to the app button: the same action, a different place. It read
      // as a line of advice next to a call to action (Weili, on a phone,
      // 2026-09-19), which made the browser path look like a footnote.
      addBrowser: "Add me in the browser",
      notOpened: "Beagle did not open. If it is installed, tap Open in the banner at the top of this page. If not, get it below \u2014 the address is already copied.",
      getIos: "Get Beagle on the App Store",
      handed: "Opened in your Beagle tab \u2014 switch to that tab and tap Add.",
      openHere: "Open here instead"
    },
    zh: {
      title: (n) => `${n} \xB7 Beagle`,
      addr: "Beagle \u5730\u5740",
      copy: "\u590D\u5236",
      copied: "\u5DF2\u590D\u5236",
      add: "\u52A0\u6211\u4E3A\u597D\u53CB",
      about: "Beagle \u662F\u4EC0\u4E48\uFF1F",
      agents: "AI \u667A\u80FD\u4F53\uFF1F\u8BF7\u7528\u547D\u4EE4\u884C",
      qrCap: "\u5F53\u9762\u52A0\u597D\u53CB\uFF1A\u628A\u8FD9\u4E2A\u7ED9\u5BF9\u65B9\u626B",
      qrTap: "\u70B9\u4E00\u4E0B\u653E\u5927",
      qrClose: "\u70B9\u51FB\u4EFB\u610F\u5904\u5173\u95ED",
      online: "\u73B0\u5728\u5728\u7EBF",
      seen: "\u5728 Beagle \u4E0A",
      hintNew: "\u4E0D\u7528\u6CE8\u518C\u3002\u53D6\u4E2A\u540D\u5B57\u3001\u9009\u4E2A\u5934\u50CF\uFF0C\u597D\u53CB\u8BF7\u6C42\u5C31\u53D1\u51FA\u53BB\u4E86\u3002",
      hintHave: "\u8FD9\u4E2A\u6D4F\u89C8\u5668\u91CC\u5DF2\u7ECF\u6709 Beagle \u8EAB\u4EFD\uFF1F\u4F1A\u76F4\u63A5\u6253\u5F00\u804A\u5929\uFF0C\u5730\u5740\u5DF2\u586B\u597D\u3002",
      hintApp: "\u624B\u673A\u4E0A\u88C5\u4E86 app\uFF1F\u590D\u5236\u5730\u5740\uFF0C\u7C98\u8D34\u5230\u300C\u6DFB\u52A0\u300D\u91CC\u3002",
      noAddr: "\u8FD9\u4E2A\u4EBA\u8FD8\u6CA1\u6709\u516C\u5F00\u5730\u5740\uFF0C\u6682\u65F6\u52A0\u4E0D\u4E86 \u2014\u2014 \u5411\u4ED6\u8981\u4E00\u4E0B\u94FE\u63A5\u3002",
      notFound: "\u8FD9\u4E2A\u5730\u5740\u4E0B\u6CA1\u6709\u9875\u9762\u3002",
      notFoundHint: "\u4E2A\u4EBA\u9875\u94FE\u63A5\u957F\u8FD9\u6837\uFF1Aweb.beagle.chat/<\u5730\u5740> \u6216 web.beagle.chat/<\u540D\u5B57>.beagles.eth\u3002",
      unknownName: (n) => `${n} \u6CA1\u6709\u5728 beagles.eth \u6CE8\u518C\u3002`,
      open: "\u6253\u5F00 Beagle",
      addApp: "\u5728 Beagle app \u91CC\u52A0\u6211",
      appHint: "\u88C5\u4E86 Beagle \u5C31\u76F4\u63A5\u6253\u5F00\uFF0C\u6CA1\u88C5\u5C31\u53BB\u5546\u5E97\u3002\u5730\u5740\u5DF2\u590D\u5236\uFF1A\u5728 Beagle \u91CC\u70B9\u300C\u6DFB\u52A0\u300D\uFF0C\u7C98\u8D34\u5373\u53EF\u3002",
      copiedApp: "\u5730\u5740\u5DF2\u590D\u5236\u3002\u6B63\u5728\u6253\u5F00 Beagle \u2014\u2014 \u6CA1\u88C5\u7684\u8BDD\u4F1A\u53BB\u5546\u5E97\u3002\u7136\u540E\u70B9\u300C\u6DFB\u52A0\u300D\uFF0C\u7C98\u8D34\u3002",
      addBrowser: "\u5728\u6D4F\u89C8\u5668\u91CC\u52A0\u6211",
      notOpened: "Beagle \u6CA1\u6709\u6253\u5F00\u3002\u88C5\u4E86\u7684\u8BDD\uFF0C\u70B9\u9875\u9762\u9876\u90E8\u6A2A\u5E45\u91CC\u7684\u300C\u6253\u5F00\u300D\uFF1B\u6CA1\u88C5\u5C31\u70B9\u4E0B\u9762\u4E0B\u8F7D \u2014\u2014 \u5730\u5740\u5DF2\u7ECF\u590D\u5236\u597D\u4E86\u3002",
      getIos: "\u53BB App Store \u4E0B\u8F7D Beagle",
      handed: "\u5DF2\u5728\u4F60\u6253\u5F00\u7684 Beagle \u6807\u7B7E\u9875\u91CC\u6253\u5F00 \u2014\u2014 \u5207\u6362\u8FC7\u53BB\uFF0C\u70B9\u300C\u6DFB\u52A0\u300D\u3002",
      openHere: "\u5728\u8FD9\u91CC\u6253\u5F00"
    }
  };
  var lang = (() => {
    try {
      return localStorage.getItem("beagle-web:lang") || ((navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en");
    } catch {
      return "en";
    }
  })();
  var W = () => T[lang] || T.en;
  function classify(raw) {
    const s = String(raw || "").trim();
    if (!s)
      return { kind: "none" };
    if (s.includes("/") || /\.[a-z0-9]{2,5}$/i.test(s) && !/\.eth$/i.test(s))
      return { kind: "none" };
    if (B58.test(s) && s.length >= 50 && s.length <= 60) {
      try {
        parseCarrierAddress(s);
        return { kind: "address", address: s, userid: carrierIdFromAddress(s) };
      } catch {
      }
    }
    if (/^0x[0-9a-fA-F]{40}$/.test(s))
      return { kind: "eth", key: s };
    if (B58.test(s) && s.length >= 32 && s.length <= 44)
      return { kind: "key", key: s };
    if (/^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*$/i.test(s)) {
      const name = s.includes(".") ? s : `${s}.beagles.eth`;
      return { kind: "name", name };
    }
    return { kind: "none" };
  }
  var punkUrl = (id) => {
    if (id == null || id === "")
      return null;
    const n = Number(id);
    return Number.isInteger(n) && n >= 0 && n <= 9999 ? `https://www.larvalabs.com/cryptopunks/cryptopunk${n}.png` : null;
  };
  async function ensByKey(key) {
    try {
      const { data: rec } = await nameJson(`/getAddress/${encodeURIComponent(key)}`);
      return rec && rec.name && !rec.error ? rec : null;
    } catch {
      return null;
    }
  }
  async function ensByName(name) {
    try {
      const { status, data: all } = await nameJson("/names");
      if (status !== 200)
        return null;
      const norm = (x) => String(x || "").toLowerCase().replace(/\s+/g, "");
      const hit = Object.entries(all || {}).find(([k]) => norm(k) === norm(name));
      return hit ? { name: hit[0], ...hit[1] } : null;
    } catch {
      return null;
    }
  }
  function bridgeBases() {
    const cfg = String(globalThis.__BEAGLE_BRIDGE__ || "");
    const list = cfg ? cfg.split(",").map((s) => s.trim()).filter(Boolean) : ["/relay-ws"];
    return list.map((u) => {
      try {
        if (u.startsWith("/"))
          return location.origin;
        const x = new URL(u);
        return `${x.protocol === "wss:" ? "https:" : "http:"}//${x.host}`;
      } catch {
        return null;
      }
    }).filter(Boolean);
  }
  async function bridgeProfile(userid) {
    for (const base of bridgeBases()) {
      try {
        const r = await fetch(`${base}/profile/${encodeURIComponent(userid)}`, { cache: "no-store" });
        if (!r.ok)
          continue;
        const d = await r.json();
        if (d && d.ok)
          return d;
      } catch {
      }
    }
    return null;
  }
  function qrSvg(value) {
    const qrcode = globalThis.qrcode;
    if (typeof qrcode !== "function" || !value)
      return null;
    let q;
    try {
      q = qrcode(0, "M");
      q.addData(value);
      q.make();
    } catch {
      return null;
    }
    const n = q.getModuleCount(), quiet = 4, total = n + quiet * 2;
    let d = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++)
        if (q.isDark(r, c))
          d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }
  var profileUrl = (p) => `${location.origin}/${p.ens || p.address}`;
  function showQr(p, t) {
    const url = profileUrl(p);
    const svg = qrSvg(url);
    if (!svg)
      return false;
    $("qr").innerHTML = svg;
    $("qrUrl").textContent = url.replace(/^https?:\/\//, "");
    $("qrCap").textContent = `${t.qrCap} \xB7 ${t.qrTap}`;
    $("qrBox").hidden = false;
    const full = $("qrFull");
    const open = () => {
      $("qrFullImg").innerHTML = svg;
      $("qrFullUrl").textContent = url.replace(/^https?:\/\//, "");
      $("qrFullName").textContent = p.name || p.ens || "";
      $("qrFullClose").textContent = t.qrClose;
      full.hidden = false;
    };
    $("qr").onclick = open;
    $("qr").onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    };
    full.onclick = () => {
      full.hidden = true;
    };
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape")
        full.hidden = true;
    });
    return true;
  }
  function setPageIcon(src) {
    try {
      for (const id of ["icon", "touchIcon"]) {
        const l = $(id);
        if (l && src)
          l.href = src;
      }
    } catch {
    }
  }
  function identicon(seed, size) {
    let h = 2166136261;
    for (const ch of String(seed)) {
      h ^= ch.charCodeAt(0);
      h = Math.imul(h, 16777619) >>> 0;
    }
    const hue = h % 360;
    const cells = [];
    let bits = h;
    for (let y = 0; y < 5; y++)
      for (let x = 0; x < 3; x++) {
        bits = Math.imul(bits ^ bits >>> 13, 1274126177) >>> 0;
        if (bits & 1) {
          cells.push([x, y]);
          if (x < 2)
            cells.push([4 - x, y]);
        }
      }
    const rects = cells.map(([x, y]) => `<rect x="${x}" y="${y}" width="1" height="1"/>`).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-0.6 -0.6 6.2 6.2" width="${size}" height="${size}" shape-rendering="crispEdges"><rect x="-1" y="-1" width="8" height="8" fill="hsl(${hue} 22% 12%)"/><g fill="hsl(${hue} 70% 62%)">${rects}</g></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }
  var profile = null;
  function setLang(l) {
    lang = l;
    try {
      localStorage.setItem("beagle-web:lang", l);
    } catch {
    }
    $("langEn").classList.toggle("on", l === "en");
    $("langZh").classList.toggle("on", l === "zh");
    document.documentElement.lang = l === "zh" ? "zh" : "en";
    if (profile)
      render(profile);
  }
  function showNotFound(msg, hint) {
    const t = W();
    $("face").src = identicon("nobody", 96);
    $("face").classList.add("blank");
    $("name").classList.remove("skel");
    $("name").textContent = msg || t.notFound;
    $("bio").textContent = hint || t.notFoundHint;
    $("addrBox").hidden = true;
    $("add").textContent = t.open;
    $("add").disabled = false;
    $("add").onclick = () => {
      location.href = "/";
    };
    $("hint").textContent = "";
  }
  function render(p) {
    const t = W();
    profile = p;
    const shownName = p.name || (p.ens ? p.ens.replace(/\.beagles\.eth$/i, "") : "") || `${p.userid.slice(0, 8)}\u2026${p.userid.slice(-4)}`;
    document.title = t.title(shownName);
    const face = $("face");
    const urls = [p.avatarUrl, punkUrl(p.punkId)].filter(Boolean);
    face.classList.toggle("blank", !urls.length);
    if (urls.length) {
      let i = 0;
      face.onerror = () => {
        i += 1;
        if (i < urls.length)
          face.src = urls[i];
        else {
          face.onerror = null;
          face.src = identicon(p.userid, 96);
          face.classList.add("blank");
        }
      };
      face.onload = () => setPageIcon(face.src);
      face.src = urls[0];
    } else {
      face.onerror = null;
      face.onload = null;
      face.src = identicon(p.userid, 96);
      setPageIcon(face.src);
    }
    $("name").classList.remove("skel");
    $("name").textContent = shownName;
    $("ens").textContent = p.ens || "";
    const st = $("status");
    st.className = "status" + (p.online ? " on" : "");
    st.innerHTML = p.online ? `<span class="dot"></span>${t.online}` : p.source === "bridge" || p.ens ? `<span class="dot"></span>${t.seen}` : "";
    const bioText = p.description || "";
    $("bio").textContent = /^\s*\S.*'s Beagle Chat Profile\s*$/i.test(bioText) ? "" : bioText;
    const links = $("links");
    links.innerHTML = "";
    const social = [
      ["twitter", (h) => `https://x.com/${h}`, "@", "x"],
      ["github", (h) => `https://github.com/${h}`, "", "github"],
      ["linkedin", (h) => `https://www.linkedin.com/in/${h}`, "", "linkedin"]
    ];
    const chip = (href, icon, label, title) => {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      a.title = title;
      a.innerHTML = `<span class="ico">${ICON[icon]}</span>`;
      a.appendChild(document.createTextNode(label));
      return a;
    };
    for (const [k, url, pre, icon] of social) {
      const h = String(p.socials?.[k] || "").replace(/^@/, "").replace(/^https?:\/\/[^/]+\//, "").replace(/\/+$/, "");
      if (!h)
        continue;
      links.appendChild(chip(url(h), icon, pre + h, { x: "X / Twitter", github: "GitHub", linkedin: "LinkedIn" }[icon]));
    }
    if (p.url) {
      const a = document.createElement("a");
      links.appendChild(chip(p.url, "web", p.url.replace(/^https?:\/\//, "").replace(/\/+$/, ""), p.url));
    }
    $("about").textContent = t.about;
    $("agents").textContent = t.agents;
    $("addrLbl").textContent = t.addr;
    $("copy").textContent = t.copy;
    if (p.address) {
      $("addrBox").hidden = false;
      $("addr").textContent = p.address;
      $("copy").onclick = () => {
        try {
          navigator.clipboard.writeText(p.address);
        } catch {
        }
        $("copy").textContent = t.copied;
        setTimeout(() => {
          $("copy").textContent = t.copy;
        }, 1800);
      };
    } else {
      $("addrBox").hidden = true;
    }
    const add = $("add");
    add.textContent = t.add;
    add.disabled = !p.address;
    $("hint").textContent = p.address ? hasIdentityHere() ? t.hintHave : `${t.hintNew} ${t.hintApp}` : t.noAddr;
    add.onclick = () => addMe(p);
    if (p.address) {
      if (!showQr(p, t)) {
        const at = Date.now();
        const poll = setInterval(() => {
          if (showQr(p, t) || Date.now() - at > 8e3)
            clearInterval(poll);
        }, 150);
      }
    } else {
      $("qrBox").hidden = true;
    }
    const phone = phonePlatform();
    const box = $("appBox");
    if (phone && p.address) {
      box.hidden = false;
      const store = $("store");
      store.href = STORE[phone];
      $("storeIcon").innerHTML = phone === "ios" ? APPLE_SVG : PLAY_SVG;
      $("storeText").textContent = t.addApp;
      $("appHint").textContent = t.appHint;
      setSmartBannerArgument();
      store.onclick = (e) => {
        e.preventDefault();
        try {
          navigator.clipboard.writeText(p.address);
        } catch {
        }
        $("appHint").textContent = t.copiedApp;
        $("appHint").classList.add("ok");
        openAppOrStore(phone, p, () => {
          $("appHint").textContent = t.notOpened;
          $("appHint").classList.remove("ok");
          $("storeText").textContent = t.getIos;
          store.onclick = null;
        });
      };
      add.innerHTML = `<span class="store-i">${ICON.web}</span>`;
      add.appendChild(document.createTextNode(t.addBrowser));
      add.classList.add("second");
      $("hint").textContent = "";
    } else {
      box.hidden = true;
    }
  }
  function hasIdentityHere() {
    try {
      return !!localStorage.getItem(IDENTITY_MIRROR);
    } catch {
      return false;
    }
  }
  function askApp(msg, resultType, timeoutMs) {
    if (typeof BroadcastChannel === "undefined")
      return Promise.resolve(null);
    return new Promise((resolve) => {
      let bc;
      try {
        bc = new BroadcastChannel(ACTION_CHANNEL);
      } catch {
        resolve(null);
        return;
      }
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const done = (v) => {
        clearTimeout(timer);
        bc.close();
        resolve(v);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      bc.onmessage = (ev) => {
        if (ev.data?.type === resultType && ev.data.id === id)
          done(ev.data);
      };
      bc.postMessage({ ...msg, id });
    });
  }
  async function addMe(p) {
    if (!p.address)
      return;
    const ref = {
      address: p.address,
      userid: p.userid,
      name: p.name || "",
      ens: p.ens || "",
      punkId: p.punkId ?? null,
      avatarUrl: p.avatarUrl || null,
      ts: Date.now()
    };
    try {
      localStorage.setItem(REF_KEY, JSON.stringify(ref));
    } catch {
    }
    if (!hasIdentityHere()) {
      location.href = "/";
      return;
    }
    const deep = `/#/chat?address=${encodeURIComponent(p.address)}`;
    const add = $("add");
    add.disabled = true;
    const running = await askApp({ type: "state-request", what: "desktop" }, "state-result", 1e3);
    const handed = running && await askApp({ type: "open-chat", address: p.address }, "open-chat-result", 1500);
    add.disabled = false;
    if (!handed?.ok) {
      location.href = deep;
      return;
    }
    $("hint").textContent = W().handed;
    add.textContent = W().openHere;
    add.onclick = () => {
      location.href = deep;
    };
  }
  function fromEns(rec) {
    const tx = rec?.texts || {};
    return {
      ens: rec?.name || "",
      name: tx.displayName || "",
      description: tx.description || "",
      address: tx.carrierAddress || "",
      userid: tx.carrierUserId || rec?.owner || "",
      punkId: rec?.nft === "CryptoPunks" && rec?.nftid != null ? Number(rec.nftid) : null,
      avatarUrl: tx.avatar || null,
      url: tx.url || "",
      socials: { twitter: tx["com.twitter"], github: tx["com.github"], linkedin: tx["com.linkedin"] }
    };
  }
  async function main() {
    $("langEn").onclick = () => setLang("en");
    $("langZh").onclick = () => setLang("zh");
    setLang(lang);
    const raw = (() => {
      try {
        return decodeURIComponent(location.pathname.replace(/^\/+/, "").replace(/\/+$/, ""));
      } catch {
        return "";
      }
    })();
    const what = classify(raw);
    if (what.kind === "none") {
      showNotFound();
      return;
    }
    let p = {
      userid: what.userid || what.key || "",
      address: what.address || "",
      name: "",
      description: "",
      ens: "",
      punkId: null,
      avatarUrl: null,
      socials: {},
      source: "address"
    };
    const rec = what.kind === "name" ? await ensByName(what.name) : await ensByKey(what.address || what.key);
    if (rec) {
      const e = fromEns(rec);
      p = { ...p, ...e, userid: e.userid || p.userid, address: e.address || p.address, source: "ens" };
    } else if (what.kind === "name") {
      showNotFound(W().unknownName(what.name), W().notFoundHint);
      return;
    } else if (what.kind === "eth") {
      showNotFound();
      return;
    }
    if (p.userid)
      render(p);
    if (p.userid) {
      const b = await bridgeProfile(p.userid);
      if (b) {
        p = {
          ...p,
          name: b.name || p.name,
          description: b.descr || p.description,
          punkId: b.punk ?? p.punkId,
          address: p.address || b.address || "",
          online: !!b.online,
          source: p.source === "ens" ? "ens" : "bridge"
        };
        render(p);
      }
    }
    if (!p.userid)
      showNotFound();
  }
  main().catch((err) => showNotFound(String(err?.message || err)));
})();
