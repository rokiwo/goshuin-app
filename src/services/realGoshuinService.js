// ホトカミ（公式Web）＆ Instagram（地域指定・同名混入防止）連携サービス
import { extractPrefectureFromSpot } from '../db/database.js';

/**
 * スポット情報から「都道府県」「市区町村」を抽出し、全国の同名神社との混同を防ぐ検索キーワードを作る
 */
export function extractSpotAreaKeywords(spot = {}) {
  const pref = extractPrefectureFromSpot(spot);
  const validPref = pref && pref !== '未分類' ? pref : '';
  const addr = String(spot.address || '').trim();
  const withoutPref = validPref && addr.startsWith(validPref)
    ? addr.slice(validPref.length).trim()
    : addr;
  // 政令市は「神戸市中央区」→「神戸市」のように市・郡・区単位を抽出
  const cityMatch = withoutPref.match(/^(.+?[市郡区町村])/);
  const rawCity = cityMatch ? cityMatch[1].trim() : '';
  const city = rawCity && rawCity !== validPref ? rawCity : '';
  const areaQuery = [validPref, city].filter(Boolean).join(' ');
  const areaLabel = `${validPref}${city}` || '所在地指定';

  return {
    prefecture: validPref,
    city,
    areaQuery,
    areaLabel
  };
}

/**
 * ホトカミ公式Web（name + location + goshuin=1）と Instagram（地域指定）の2つだけに絞った確認リンクを生成
 */
export function buildRealGoshuinLinks(spot) {
  const cleanName = (spot?.name || '').replace(/（.*?）|\(.*?\)|\s+/g, '');
  const { prefecture, city, areaLabel } = extractSpotAreaKeywords(spot);
  const locToken = city || prefecture;
  const hotokamiLocation = `${prefecture}${city}`.trim();
  const instaKeyword = [cleanName, locToken, '御朱印'].filter(Boolean).join(' ');

  const hotokamiParams = new URLSearchParams();
  if (cleanName) hotokamiParams.set('name', cleanName);
  if (hotokamiLocation) hotokamiParams.set('location', hotokamiLocation);
  hotokamiParams.set('goshuin', '1');

  return [
    {
      id: 'hotokami',
      label: 'ホトカミ',
      subLabel: `${areaLabel}「${cleanName}」の御朱印情報`,
      url: `https://hotokami.jp/search/?${hotokamiParams.toString()}`,
      badgeColor: 'bg-shuiro text-washi'
    },
    {
      id: 'instagram',
      label: 'Instagram',
      subLabel: `「${instaKeyword}」で同名除外検索`,
      url: `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(
        instaKeyword
      )}`,
      badgeColor: 'bg-gradient-to-r from-pink-600 via-rose-500 to-amber-500 text-white'
    }
  ];
}
