// 国土地理院（GSI）住所検索APIを主軸とした高精度ジオコーディング＆既存座標自動補正サービス
// ・明石フォールバック (34.6494, 134.9961) や座標欠損、住所と大きくズレたピンを番地レベルで正確に修復する
// ・失敗時にダミー座標は絶対に返さない（null を返す）

import {
  db,
  toFiniteCoord,
  extractPrefectureFromSpot,
  ALL_PREFECTURES
} from '../db/database.js';
import { calcDistanceMeters } from './shrineSearchService.js';

const VERIFIED_CACHE_KEY = 'goshuin_coord_verified_v1';

// 旧バージョンでジオコーディング失敗時に埋め込まれてしまった明石駅周辺のダミー座標
const LEGACY_AKASHI_LAT = 34.6494;
const LEGACY_AKASHI_LNG = 134.9961;

/**
 * 日本の住所文字列をジオコーディング向けに正規化
 * - 郵便番号除去、Wikipedia説明文除去（「〜にある神社」など）
 * - 全角数字・全角ハイフンを半角へ統一
 * - 「２７９ 279番地」のような重複番地を整理
 */
export function normalizeJapaneseAddress(raw = '') {
  let s = String(raw || '').trim();
  if (!s) return '';

  // 郵便番号を除去
  s = s.replace(/^〒\s*\d{3}[-ー−―‐ｰ－]?\d{4}\s*/, '');
  // Wikipedia由来などの説明文（「にある神社」「の東山丘陵にある〜」等）を除去
  s = s.replace(/(?:の[^市区町村]+)?にある(?:神社|寺院|高野山|真言宗|天台宗|曹洞宗|浄土|臨済|日蓮|仏教|社寺|お寺).*$/, '');
  s = s.replace(/（Wikipedia.*?）|\(Wikipedia.*?\)/gi, '');
  // 全角英数字→半角
  s = s.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  // 各種ハイフン・長音を半角ハイフンへ
  s = s.replace(/[−ー―‐ｰ－]/g, '-');
  // 全角スペース→半角スペース
  s = s.replace(/\u3000/g, ' ');
  // 重複番地（例: "地徳279 279番地" -> "地徳279"）
  s = s.replace(/(\d+)\s+\1番地?号?/g, '$1');
  // 空白を詰める
  s = s.replace(/\s+/g, '').trim();

  // 「日本」だけや県名だけの場合は詳細住所として不十分
  if (s === '日本' || ALL_PREFECTURES.includes(s)) return '';
  return s;
}

/**
 * 住所文字列から都道府県名を抽出（フルネーム一致）
 */
function detectPrefFromAddress(addr = '') {
  const s = String(addr || '');
  let best = '';
  let bestIdx = Infinity;
  for (const pref of ALL_PREFECTURES) {
    const idx = s.indexOf(pref);
    if (idx >= 0 && idx < bestIdx) {
      bestIdx = idx;
      best = pref;
    }
  }
  return best;
}

/**
 * 番地・号レベルの情報を含む住所かどうか判定
 */
function hasBanchiDetail(addr = '') {
  return /(?:[0-9]+丁目)?[0-9]+(?:-[0-9]+)*|[0-9]+番地?/.test(addr);
}

/**
 * 旧バージョンの明石ダミー座標 (34.6494, 134.9961) に張り付いてしまっているか判定
 */
export function isLegacyAkashiFallbackCoord(lat, lng, address = '') {
  const nLat = toFiniteCoord(lat);
  const nLng = toFiniteCoord(lng);
  if (nLat === undefined || nLng === undefined) return false;
  const distToAkashi = calcDistanceMeters(nLat, nLng, LEGACY_AKASHI_LAT, LEGACY_AKASHI_LNG);
  if (distToAkashi > 80) return false;

  const addr = String(address || '');
  // 本当に明石駅すぐ近く（明石公園・大明石町・本町・相生町・桜町・鍛治屋町・山下町・人丸町等）でない限りダミー扱い
  if (!addr) return true;
  if (!addr.includes('明石市')) return true;
  if (/(魚住|二見|大久保|江井島|西明石|朝霧|松江|林崎|藤江)/.test(addr)) return true;
  return false;
}

async function fetchJsonWithTimeout(url, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GSI（国土地理院）住所検索APIで正確な緯度経度を取得
 * - 番地込み → 字除去 → 町丁目の順に段階照合
 * - 入力住所の都道府県と一致する候補を最優先
 */
async function geocodeViaGsi(normAddr, expectedPref) {
  const withoutAza = normAddr.replace(/字[^0-9甲乙丙丁]+/g, '');
  const townOnly = withoutAza.replace(/(\d+丁目)?(?:[甲乙丙丁])?[\d-]+.*$/, '$1');

  const queries = [
    { q: normAddr, stage: hasBanchiDetail(normAddr) ? 'banchi' : 'town' },
    { q: withoutAza, stage: hasBanchiDetail(withoutAza) ? 'banchi' : 'town' },
    { q: townOnly, stage: 'town' }
  ].filter(
    (item, idx, arr) =>
      item.q &&
      item.q.length >= 4 &&
      !ALL_PREFECTURES.includes(item.q) &&
      arr.findIndex((a) => a.q === item.q) === idx
  );

  for (const { q, stage } of queries) {
    const url = `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`;
    const data = await fetchJsonWithTimeout(url, 5500);
    if (!Array.isArray(data) || data.length === 0) continue;

    // 都道府県一致を優先して最適候補を選択
    const validCandidates = data.filter((item) => {
      const coords = item?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) return false;
      const lat = toFiniteCoord(coords[1]);
      const lng = toFiniteCoord(coords[0]);
      if (lat === undefined || lng === undefined) return false;
      if (lat < 20 || lat > 46 || lng < 122 || lng > 154) return false;
      if (expectedPref) {
        const title = String(item?.properties?.title || '');
        const titlePref = detectPrefFromAddress(title);
        if (titlePref && titlePref !== expectedPref) return false;
      }
      return true;
    });

    if (validCandidates.length === 0) continue;

    // 番地・号を含む最も具体的な一致を優先
    const best =
      validCandidates.find((c) => /[０-９0-9]+番/.test(c?.properties?.title || '')) ||
      validCandidates[0];
    const title = String(best?.properties?.title || '');
    const lat = Number(best.geometry.coordinates[1]);
    const lng = Number(best.geometry.coordinates[0]);

    let precision = 'city';
    if (/[０-９0-9]+番|号$/.test(title)) {
      precision = 'banchi';
    } else if (stage === 'banchi' && /[一二三四五六七八九十０-９0-9]+丁目/.test(title)) {
      precision = 'town';
    } else if (/(?:町|村|丁目|字|山|通|浜|島|丘|台|園|谷|里|川|原|森|林|野)/.test(title.replace(/^.+?[市区郡]/, ''))) {
      precision = 'town';
    }

    return {
      lat,
      lng,
      matchedTitle: title,
      precision,
      source: 'gsi'
    };
  }

  return null;
}

/**
 * フォールバック：OSM Nominatim（GSIで見つからない住所用）
 */
async function geocodeViaNominatim(normAddr, spotName, expectedPref) {
  const queries = [normAddr, spotName ? `${spotName} ${normAddr}` : ''].filter(
    (q, idx, arr) => q && q.length >= 4 && arr.indexOf(q) === idx
  );

  for (const q of queries) {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=jp&q=${encodeURIComponent(
      q
    )}&limit=3&accept-language=ja`;
    const data = await fetchJsonWithTimeout(url, 5500);
    if (!Array.isArray(data) || data.length === 0) continue;

    const match = data.find((item) => {
      const lat = toFiniteCoord(item?.lat);
      const lng = toFiniteCoord(item?.lon);
      if (lat === undefined || lng === undefined) return false;
      if (expectedPref) {
        const disp = String(item?.display_name || '');
        const itemPref = detectPrefFromAddress(disp);
        if (itemPref && itemPref !== expectedPref) return false;
      }
      return true;
    });

    if (match) {
      return {
        lat: Number(match.lat),
        lng: Number(match.lon),
        matchedTitle: String(match.display_name || ''),
        precision: match.address?.house_number ? 'banchi' : 'town',
        source: 'nominatim'
      };
    }
  }
  return null;
}

/**
 * 日本の住所から正確な緯度経度を算出する統一関数
 * - 国土地理院（GSI）住所検索APIを最優先
 * - ダミー座標は絶対に返さない
 */
export async function geocodeJapaneseAddress(address, spotName = '') {
  const normAddr = normalizeJapaneseAddress(address);
  if (!normAddr) return null;
  const expectedPref = detectPrefFromAddress(normAddr);

  const gsiResult = await geocodeViaGsi(normAddr, expectedPref);
  if (gsiResult) return gsiResult;

  const nomResult = await geocodeViaNominatim(normAddr, spotName, expectedPref);
  if (nomResult) return nomResult;

  return null;
}

function readVerifiedCache() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(VERIFIED_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeVerifiedCache(cacheObj) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(VERIFIED_CACHE_KEY, JSON.stringify(cacheObj));
  } catch {
    // ignore quota errors
  }
}

let activeRepairPromise = null;

/**
 * 既に保存されている参拝記録（db.visits）とお気に入り（db.favorites）の座標を住所と照合し、
 * 明石フォールバック座標・座標欠損・大きな位置ズレを国土地理院APIで正確に自動修復する
 *
 * @param {object} options
 * @param {boolean} options.forceAll - キャッシュを無視して全件再チェックするか
 * @returns {Promise<{fixedVisits:number, fixedFavorites:number, totalFixed:number, fixedNames:string[]}>}
 */
export function repairMisplacedSpotCoordinates({ forceAll = false } = {}) {
  if (activeRepairPromise && !forceAll) {
    return activeRepairPromise;
  }

  const run = async () => {
    const visits = await db.visits.toArray();
    const favorites = await db.favorites.toArray();
    const verifiedCache = forceAll ? {} : readVerifiedCache();
    let cacheChanged = false;

    // 同じ正規化住所は1回だけジオコーディングして使い回す
    const geocodeMemo = new Map();
    const resolveAddr = async (addr, name) => {
      const norm = normalizeJapaneseAddress(addr);
      if (!norm) return null;
      if (geocodeMemo.has(norm)) return geocodeMemo.get(norm);
      const res = await geocodeJapaneseAddress(addr, name);
      geocodeMemo.set(norm, res);
      return res;
    };

    const shouldUpdateCoord = (curLat, curLng, addr, geo) => {
      if (!geo) return false;
      const lat = toFiniteCoord(curLat);
      const lng = toFiniteCoord(curLng);
      // 1. 座標未設定 or 明石ダミー座標 → 無条件で修復
      if (lat === undefined || lng === undefined) return true;
      if (isLegacyAkashiFallbackCoord(lat, lng, addr)) return true;

      // 2. 住所の都道府県と保存座標の都道府県が明らかに食い違っている場合（県境誤差を避けるため8km以上）
      const dist = calcDistanceMeters(lat, lng, geo.lat, geo.lng);
      const addrPref = detectPrefFromAddress(addr);
      const coordPref = extractPrefectureFromSpot({ address: '', lat, lng });
      if (addrPref && coordPref !== '未分類' && addrPref !== coordPref && dist > 8000) {
        return true;
      }

      // 3. 番地一致（高精度）と 600m 以上ズレている場合は番地座標へ修正
      if (geo.precision === 'banchi' && dist > 600) return true;
      // 4. 町丁目一致と 4km 以上ズレている場合は修正（町名のみの住所で1〜3km以内の実在社殿座標は壊さない）
      if (geo.precision === 'town' && dist > 4000) return true;
      // 5. 市区町村一致と 12km 以上ズレている場合は修正
      if (geo.precision === 'city' && dist > 12000) return true;

      return false;
    };

    const nowIso = new Date().toISOString();
    const fixedVisitRows = [];
    const fixedFavRows = [];
    const fixedNameSet = new Set();

    // 1. 参拝記録をチェック
    for (const rec of visits) {
      if (!rec?.spotId) continue;
      const addr = String(rec.address || '').trim();
      const norm = normalizeJapaneseAddress(addr);
      if (!norm) continue;

      const cacheKey = `v:${rec.spotId}`;
      const isBrokenCoord =
        toFiniteCoord(rec.lat) === undefined ||
        toFiniteCoord(rec.lng) === undefined ||
        isLegacyAkashiFallbackCoord(rec.lat, rec.lng, addr);

      if (!forceAll && !isBrokenCoord && verifiedCache[cacheKey] === norm) {
        continue;
      }

      const geo = await resolveAddr(addr, rec.name);
      if (geo) {
        if (shouldUpdateCoord(rec.lat, rec.lng, addr, geo)) {
          fixedVisitRows.push({
            ...rec,
            lat: geo.lat,
            lng: geo.lng,
            updatedAt: nowIso
          });
          if (rec.name) fixedNameSet.add(rec.name);
        }
        verifiedCache[cacheKey] = norm;
        cacheChanged = true;
      }
    }

    // 2. お気に入り記録をチェック
    for (const fav of favorites) {
      if (!fav?.spotId) continue;
      const addr = String(fav.address || '').trim();
      const norm = normalizeJapaneseAddress(addr);
      if (!norm) continue;

      const cacheKey = `f:${fav.spotId}`;
      const isBrokenCoord =
        toFiniteCoord(fav.lat) === undefined ||
        toFiniteCoord(fav.lng) === undefined ||
        isLegacyAkashiFallbackCoord(fav.lat, fav.lng, addr);

      if (!forceAll && !isBrokenCoord && verifiedCache[cacheKey] === norm) {
        continue;
      }

      const geo = await resolveAddr(addr, fav.name);
      if (geo) {
        if (shouldUpdateCoord(fav.lat, fav.lng, addr, geo)) {
          fixedFavRows.push({
            ...fav,
            lat: geo.lat,
            lng: geo.lng,
            updatedAt: nowIso
          });
          if (fav.name) fixedNameSet.add(fav.name);
        }
        verifiedCache[cacheKey] = norm;
        cacheChanged = true;
      }
    }

    if (fixedVisitRows.length > 0 || fixedFavRows.length > 0) {
      await db.transaction('rw', db.visits, db.favorites, async () => {
        if (fixedVisitRows.length > 0) {
          await db.visits.bulkPut(fixedVisitRows);
        }
        if (fixedFavRows.length > 0) {
          await db.favorites.bulkPut(fixedFavRows);
        }
      });

      // 夫婦クラウド共有中なら修復後の正確な座標をパートナー端末にも自動同期
      import('./coupleSyncService.js')
        .then((mod) => {
          if (mod && typeof mod.syncCoupleIfConnectedThrottled === 'function') {
            mod.syncCoupleIfConnectedThrottled(500).catch(() => {});
          }
        })
        .catch(() => {});
    }

    if (cacheChanged) {
      writeVerifiedCache(verifiedCache);
    }

    return {
      fixedVisits: fixedVisitRows.length,
      fixedFavorites: fixedFavRows.length,
      totalFixed: fixedVisitRows.length + fixedFavRows.length,
      fixedNames: Array.from(fixedNameSet)
    };
  };

  const p = run().finally(() => {
    if (activeRepairPromise === p) {
      activeRepairPromise = null;
    }
  });
  activeRepairPromise = p;
  return p;
}
