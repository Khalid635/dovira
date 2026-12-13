// Popup / options localization (#13). The app UI is bilingual (en + bn); the
// extension follows the language the app already synced (the /extension-settings
// response carries it, background.ts stores it under `language`). When no
// synced language exists — first install, app never run — it falls back to the
// browser language: Bangla browsers get `bn`, everything else `en`.

export type ExtLanguage = 'en' | 'bn'

const en = {
  'status.checking': 'Checking app…',
  'status.connected': 'Connected to DOVIRA',
  'status.connectedApp': 'Connected to the DOVIRA app.',
  'status.notPaired': 'Not paired — paste the token in Options.',
  'status.appNotRunning': 'DOVIRA app is not running — start the desktop app.',
  'status.couldNotReach': 'Could not reach the DOVIRA app.',
  'status.paired': 'Paired with the DOVIRA app.',
  'status.saved': 'Saved.',
  'status.testing': 'Testing…',
  'status.pairingFailed':
    'Pairing failed — the token is wrong or missing. Copy the current token from the app.',
  'status.notSaved': 'Not saved yet.',
  'tab.tasks': 'Tasks',
  'tab.resources': 'Resources',
  'tab.images': 'Images',
  'tab.resourcesCount': 'Resources ({n})',
  'tab.imagesCount': 'Images ({n})',
  'btn.download': 'Download',
  'btn.downloadSelected': 'Download selected',
  'btn.downloadSelectedCount': 'Download selected ({n})',
  'btn.clear': 'Clear',
  'btn.sendToApp': 'Send to app',
  'btn.sending': 'Sending…',
  'btn.sent': 'Sent ✓',
  'btn.sentCount': 'Sent {n} ✓',
  'btn.sentFailed': 'Sent {sent}, failed {failed}',
  'btn.failed': 'Failed',
  'btn.save': 'Save',
  'btn.test': 'Test connection',
  'kind.hls': 'HLS stream',
  'kind.dash': 'DASH stream',
  'kind.video': 'Video',
  'kind.audio': 'Audio',
  'kind.subtitle': 'Subtitles',
  'kind.image': 'Image',
  'empty.noTab': 'No active tab to inspect.',
  'empty.linksBlocked': 'Cannot read links on this page.',
  'empty.noLinksHint': 'No links on this page. Open a page with links or a video, then try again.',
  'empty.noImagesHint':
    'No images found on this page yet. Scroll or reload the page so images load.',
  'empty.noMedia':
    'No media detected on this page yet. Play a video or reload the page — DOVIRA lists video, audio, and stream links as the page loads them.',
  'empty.sniffingOff':
    'Media sniffing is off. Turn it on in the extension Options to list media on pages.',
  'empty.cleared': 'Cleared. Reload the page or play media to detect resources again.',
  'meta.segments': '{n} segments',
  'meta.segmentOne': '1 segment',
  'label.token': 'Pairing token',
  'label.tokenPlaceholder': 'Paste the token from the app',
  'label.port': 'Local API port',
  'label.sniffing': 'Media sniffing (list videos, streams, and images in the popup)',
  'hint.pairing':
    'Pair this extension with the DOVIRA desktop app: copy the pairing token from the app (Settings > Browser & Cookies) and paste it here. The app must be running on this PC.',
  'hint.controls':
    'Floating button and download intercept are controlled from the DOVIRA app (Settings > Setup & diagnostics).',
  'hint.sniffing':
    "Sniffing watches the media your pages load (video, audio, HLS/DASH streams, images) and lists it in the popup's Resources and Images tabs, with a count on the toolbar icon. It is local-only: the list stays in your browser's memory, is cleared when you navigate or close the tab, and nothing leaves this machine except a download you explicitly send to the DOVIRA app. Turn it off here and collection stops immediately. New permissions in this version: webRequest (observe media responses to classify them — never blocks or changes requests) and tabs (know which tab a resource belongs to, clear lists on navigation, show the badge count)."
}

/** Human-written Bangla, matching the app's bn.json tone (তুমি-register verbs
 * for actions, full sentences for notices). */
const bn: Record<keyof typeof en, string> = {
  'status.checking': 'অ্যাপ যাচাই হচ্ছে…',
  'status.connected': 'DOVIRA-এর সাথে সংযুক্ত',
  'status.connectedApp': 'DOVIRA অ্যাপের সাথে সংযুক্ত।',
  'status.notPaired': 'পেয়ার হয়নি — Options-এ টোকেন বসাও।',
  'status.appNotRunning': 'DOVIRA অ্যাপ চালু নেই — ডেস্কটপ অ্যাপটি চালু করো।',
  'status.couldNotReach': 'DOVIRA অ্যাপে পৌঁছানো যাচ্ছে না।',
  'status.paired': 'DOVIRA অ্যাপের সাথে পেয়ার হয়েছে।',
  'status.saved': 'সংরক্ষিত হয়েছে।',
  'status.testing': 'যাচাই হচ্ছে…',
  'status.pairingFailed':
    'পেয়ারিং ব্যর্থ হয়েছে — টোকেনটি ভুল বা নেই। অ্যাপ থেকে বর্তমান টোকেনটি কপি করো।',
  'status.notSaved': 'এখনো সংরক্ষিত হয়নি।',
  'tab.tasks': 'টাস্ক',
  'tab.resources': 'রিসোর্স',
  'tab.images': 'ছবি',
  'tab.resourcesCount': 'রিসোর্স ({n})',
  'tab.imagesCount': 'ছবি ({n})',
  'btn.download': 'ডাউনলোড',
  'btn.downloadSelected': 'নির্বাচিতগুলো ডাউনলোড করো',
  'btn.downloadSelectedCount': 'নির্বাচিত {n}টি ডাউনলোড করো',
  'btn.clear': 'মুছে ফেলো',
  'btn.sendToApp': 'অ্যাপে পাঠাও',
  'btn.sending': 'পাঠানো হচ্ছে…',
  'btn.sent': 'পাঠানো হয়েছে ✓',
  'btn.sentCount': '{n}টি পাঠানো হয়েছে ✓',
  'btn.sentFailed': '{sent}টি পাঠানো হয়েছে, {failed}টি ব্যর্থ',
  'btn.failed': 'ব্যর্থ',
  'btn.save': 'সংরক্ষণ করো',
  'btn.test': 'সংযোগ পরীক্ষা করো',
  'kind.hls': 'HLS স্ট্রিম',
  'kind.dash': 'DASH স্ট্রিম',
  'kind.video': 'ভিডিও',
  'kind.audio': 'অডিও',
  'kind.subtitle': 'সাবটাইটেল',
  'kind.image': 'ছবি',
  'empty.noTab': 'দেখার মতো কোনো সক্রিয় ট্যাব নেই।',
  'empty.linksBlocked': 'এই পৃষ্ঠার লিংক পড়া যাচ্ছে না।',
  'empty.noLinksHint':
    'এই পৃষ্ঠায় কোনো লিংক নেই। লিংক বা ভিডিও আছে এমন একটি পৃষ্ঠা খুলে আবার চেষ্টা করো।',
  'empty.noImagesHint':
    'এই পৃষ্ঠায় এখনো কোনো ছবি পাওয়া যায়নি। ছবি লোড হওয়ার জন্য পৃষ্ঠাটি স্ক্রল বা রিলোড করো।',
  'empty.noMedia':
    'এই পৃষ্ঠায় এখনো কোনো মিডিয়া ধরা পড়েনি। একটি ভিডিও চালাও বা পৃষ্ঠাটি রিলোড করো — পৃষ্ঠা লোড হওয়ার সাথে সাথে DOVIRA ভিডিও, অডিও ও স্ট্রিম লিংকের তালিকা বানায়।',
  'empty.sniffingOff':
    'মিডিয়া স্নিফিং বন্ধ আছে। পৃষ্ঠার মিডিয়ার তালিকা পেতে এক্সটেনশনের Options থেকে এটি চালু করো।',
  'empty.cleared': 'মুছে ফেলা হয়েছে। আবার রিসোর্স ধরতে পৃষ্ঠাটি রিলোড করো বা মিডিয়া চালাও।',
  'meta.segments': '{n}টি অংশ',
  'meta.segmentOne': '১টি অংশ',
  'label.token': 'পেয়ারিং টোকেন',
  'label.tokenPlaceholder': 'অ্যাপ থেকে টোকেনটি বসাও',
  'label.port': 'লোকাল API পোর্ট',
  'label.sniffing': 'মিডিয়া স্নিফিং (পপআপে ভিডিও, স্ট্রিম ও ছবির তালিকা)',
  'hint.pairing':
    'এই এক্সটেনশনটি DOVIRA ডেস্কটপ অ্যাপের সাথে পেয়ার করো: অ্যাপ থেকে পেয়ারিং টোকেনটি কপি করে (Settings > Browser & Cookies) এখানে বসাও। অ্যাপটি অবশ্যই এই পিসিতে চালু থাকতে হবে।',
  'hint.controls':
    'ফ্লোটিং বোতাম ও ডাউনলোড ইন্টারসেপ্ট DOVIRA অ্যাপ থেকে নিয়ন্ত্রিত হয় (Settings > Setup & diagnostics)।',
  'hint.sniffing':
    'স্নিফিং তোমার পৃষ্ঠাগুলো যে মিডিয়া লোড করে (ভিডিও, অডিও, HLS/DASH স্ট্রিম, ছবি) সেগুলো দেখে এবং পপআপের Resources ও Images ট্যাবে তালিকাভুক্ত করে; টুলবার আইকনে সংখ্যাও দেখায়। এটি সম্পূর্ণ লোকাল: তালিকাটি ব্রাউজারের মেমোরিতেই থাকে, ট্যাব বদলালে বা বন্ধ করলে মুছে যায়, আর তোমার স্পষ্টভাবে DOVIRA অ্যাপে পাঠানো ডাউনলোড ছাড়া কিছুই এই মেশিনের বাইরে যায় না। এখানে বন্ধ করলে সংগ্রহ সঙ্গে সঙ্গে থেমে যায়। এই সংস্করণের নতুন অনুমতি: webRequest (মিডিয়া রেসপন্স শ্রেণিবদ্ধ করতে দেখে — কখনো ব্লক বা পরিবর্তন করে না) এবং tabs (কোন ট্যাবের রিসোর্স তা জানতে, নেভিগেশনে তালিকা মুছতে, ব্যাজ সংখ্যা দেখাতে)।'
}

const dicts: Record<ExtLanguage, Record<string, string>> = { en, bn }

/** The synced app language wins; otherwise the browser language. */
export function resolveLang(stored: unknown, browserLang: string): ExtLanguage {
  if (stored === 'en' || stored === 'bn') return stored
  return browserLang.toLowerCase().startsWith('bn') ? 'bn' : 'en'
}

export function t(
  lang: ExtLanguage,
  key: string,
  params?: Record<string, string | number>
): string {
  let s = dicts[lang][key] ?? en[key as keyof typeof en] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v))
  }
  return s
}

/** Fills every element marked data-i18n="<key>" with its translated text, and
 * data-i18n-placeholder="<key>" inputs with translated placeholder text. */
export function applyDomI18n(lang: ExtLanguage, root: Document): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    el.textContent = t(lang, el.dataset['i18n'] ?? '')
  }
  for (const el of root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]')) {
    el.placeholder = t(lang, el.dataset['i18nPlaceholder'] ?? '')
  }
}

/** Reads the synced language, resolves it against the browser language and
 * applies the static DOM texts. Returns the resolved language for t() calls. */
export async function initI18n(doc: Document): Promise<ExtLanguage> {
  let stored: unknown
  try {
    stored = (await chrome.storage.local.get(['language']))['language']
  } catch {
    stored = undefined
  }
  const lang = resolveLang(stored, navigator.language)
  applyDomI18n(lang, doc)
  return lang
}
