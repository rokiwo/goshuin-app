import React, { useEffect, useState, useRef } from 'react';
import { MapContainer, TileLayer, Marker, useMap } from 'react-leaflet';
import L from 'leaflet';
import {
  Navigation,
  RefreshCw,
  CheckCircle2,
  Camera,
  MapPin,
  Layers,
  Star,
  ChevronDown,
  ChevronUp,
  AlertCircle
} from 'lucide-react';
import {
  toggleFavoriteSpot,
  extractPrefectureFromSpot,
  groupFavoritesByPrefecture
} from '../db/database.js';
import { emitToast } from '../utils/toast.js';

// 地図タイルレイヤー定義（デフォルト：見やすいGoogleマップ日本語標準地図）
const MAP_TILE_STYLES = {
  google_road: {
    id: 'google_road',
    label: 'Googleマップ',
    url: 'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}&hl=ja',
    attribution: '&copy; Google Maps'
  },
  google_hybrid: {
    id: 'google_hybrid',
    label: '航空写真',
    url: 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}&hl=ja',
    attribution: '&copy; Google Maps Satellite'
  },
  osm: {
    id: 'osm',
    label: 'OSM地図',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap'
  }
};

/**
 * 神社（朱色鳥居）とお寺（緑色寺院）、および参拝済／お気に入りバッジ付きのカスタムSVGピン
 */
function createCustomSpotIcon(spot, visitRecord, isSelected, isFavorite = false) {
  const isShrine = spot.type === 'shrine';
  const isVisited = Boolean(visitRecord?.visited);
  const bgColor = isShrine ? '#c93a40' : '#2d6a4f';
  const borderColor = isSelected ? '#c5a059' : isFavorite ? '#f59e0b' : '#fcfaf2';
  const scale = isSelected ? 1.18 : 1;

  const innerSvg = isShrine
    ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fcfaf2" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
         <path d="M3 6c5 1.2 13 1.2 18 0" />
         <path d="M5 10h14" />
         <path d="M7 6v15" />
         <path d="M17 6v15" />
         <path d="M12 6v4" />
       </svg>`
    : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fcfaf2" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
         <path d="M4 10c4-4 12-4 16 0" />
         <path d="M12 3v3" />
         <path d="M6 10v9h12v-9" />
         <path d="M3 19h18" />
         <path d="M10 14h4v5h-4z" />
       </svg>`;

  const visitedBadge = isVisited
    ? `<div style="position:absolute;top:-5px;right:-6px;background:#c5a059;color:#1a1a1a;font-size:9px;font-weight:900;width:16px;height:16px;border-radius:9999px;display:flex;align-items:center;justify-content:center;border:1.5px solid #fcfaf2;box-shadow:0 2px 4px rgba(0,0,0,0.3);">済</div>`
    : '';

  const favoriteBadge = isFavorite
    ? `<div style="position:absolute;top:-5px;left:-6px;background:#f59e0b;color:#ffffff;font-size:9px;font-weight:900;width:16px;height:16px;border-radius:9999px;display:flex;align-items:center;justify-content:center;border:1.5px solid #fcfaf2;box-shadow:0 2px 4px rgba(0,0,0,0.3);">★</div>`
    : '';

  const html = `
    <div class="custom-pin-wrapper" style="position:relative;width:38px;height:46px;transform:scale(${scale});transform-origin:bottom center;">
      <div style="
        width:36px;
        height:36px;
        border-radius:9999px;
        background:${bgColor};
        border:2.5px solid ${borderColor};
        box-shadow:0 4px 10px rgba(26,26,26,0.35);
        display:flex;
        align-items:center;
        justify-content:center;
      ">
        ${innerSvg}
      </div>
      <div style="
        width:0;
        height:0;
        border-left:6px solid transparent;
        border-right:6px solid transparent;
        border-top:9px solid ${bgColor};
        margin:-2px auto 0 auto;
      "></div>
      ${visitedBadge}
      ${favoriteBadge}
    </div>
  `;

  return L.divIcon({
    className: 'bg-transparent border-0',
    html,
    iconSize: [38, 46],
    iconAnchor: [19, 44]
  });
}

/**
 * 現在地を示す青いパルスマーカー
 */
const userLocationIcon = L.divIcon({
  className: 'bg-transparent border-0',
  html: `
    <div style="position:relative;width:22px;height:22px;display:flex;align-items:center;justify-content:center;">
      <div style="position:absolute;width:22px;height:22px;border-radius:9999px;background:rgba(59,130,246,0.35);animation:ping 1.8s cubic-bezier(0,0,0.2,1) infinite;"></div>
      <div style="position:relative;width:12px;height:12px;border-radius:9999px;background:#2563eb;border:2.5px solid #ffffff;box-shadow:0 2px 6px rgba(0,0,0,0.3);"></div>
    </div>
  `,
  iconSize: [22, 22],
  iconAnchor: [11, 11]
});

/**
 * 地図の中心移動・県別／全体フィット用内部コントローラー
 */
function MapController({ targetCoord, boundsTarget }) {
  const map = useMap();

  useEffect(() => {
    if (
      targetCoord &&
      typeof targetCoord.lat === 'number' &&
      typeof targetCoord.lng === 'number' &&
      Number.isFinite(targetCoord.lat) &&
      Number.isFinite(targetCoord.lng)
    ) {
      map.flyTo([targetCoord.lat, targetCoord.lng], targetCoord.zoom || 15, {
        duration: 0.75
      });
    }
  }, [targetCoord, map]);

  useEffect(() => {
    if (!boundsTarget || !Array.isArray(boundsTarget.coords) || boundsTarget.coords.length === 0) {
      return;
    }
    const valid = boundsTarget.coords.filter(
      (c) =>
        typeof c.lat === 'number' &&
        typeof c.lng === 'number' &&
        Number.isFinite(c.lat) &&
        Number.isFinite(c.lng)
    );
    if (valid.length === 0) return;

    if (valid.length === 1) {
      map.flyTo([valid[0].lat, valid[0].lng], 14, { duration: 0.7 });
      return;
    }

    const bounds = L.latLngBounds(valid.map((c) => [c.lat, c.lng]));
    map.fitBounds(bounds, {
      paddingTopLeft: [36, 112],
      paddingBottomRight: [36, 175],
      maxZoom: 14,
      animate: true
    });
  }, [boundsTarget, map]);

  return null;
}

/**
 * 行ったことのある神社・お寺（参拝済）と、お気に入り（行きたい）だけを正確に表示する「マイマップ」
 */
export default function MapView({
  userLocation,
  spots = [],
  visitMap = {},
  favoriteMap = {},
  selectedSpot,
  onSelectSpot,
  filterType = 'all',
  onFilterChange,
  selectedPrefecture = 'ALL',
  onChangePrefecture,
  fitTrigger = 0,
  flyTarget,
  onRecenterUser,
  isCoupleConnected = false,
  onQuickSyncCouple,
  isRepairingCoords = false,
  onRepairCoordinates
}) {
  const [tileStyleKey, setTileStyleKey] = useState('google_road');
  const [isQuickSyncing, setIsQuickSyncing] = useState(false);
  const [favUnvisitedOnly, setFavUnvisitedOnly] = useState(false);
  const [isBottomCardsMinimized, setIsBottomCardsMinimized] = useState(false);
  const [boundsTarget, setBoundsTarget] = useState(null);
  const [manualFitCount, setManualFitCount] = useState(0);
  const lastFitSigRef = useRef('');

  const currentTile = MAP_TILE_STYLES[tileStyleKey] || MAP_TILE_STYLES.google_road;

  const cycleTileStyle = () => {
    if (tileStyleKey === 'google_road') setTileStyleKey('google_hybrid');
    else if (tileStyleKey === 'google_hybrid') setTileStyleKey('osm');
    else setTileStyleKey('google_road');
  };

  // スポットの都道府県解決（お気に入り手動指定 ＞ スポット保持 ＞ 住所自動判定）
  const resolveSpotPrefecture = React.useCallback(
    (spot) =>
      favoriteMap[spot.id]?.prefecture || spot.prefecture || extractPrefectureFromSpot(spot),
    [favoriteMap]
  );

  // 都道府県付きマイスポット一覧
  const enrichedSpots = React.useMemo(
    () =>
      spots.map((s) => ({
        ...s,
        prefecture: resolveSpotPrefecture(s)
      })),
    [spots, resolveSpotPrefecture]
  );

  // 種別フィルタのみ適用した一覧（都道府県タブの件数表示用）
  const typeFilteredSpots = React.useMemo(
    () =>
      enrichedSpots.filter((spot) => {
        if (filterType === 'visited') return Boolean(visitMap[spot.id]?.visited);
        if (filterType === 'favorite') {
          if (!favoriteMap[spot.id]) return false;
          if (favUnvisitedOnly && visitMap[spot.id]?.visited) return false;
          return true;
        }
        if (filterType === 'shrine') return spot.type === 'shrine';
        if (filterType === 'temple') return spot.type === 'temple';
        return true; // 'all': 参拝済 ＋ お気に入り
      }),
    [enrichedSpots, filterType, visitMap, favoriteMap, favUnvisitedOnly]
  );

  // 都道府県ごとのグループ
  const prefGroups = React.useMemo(
    () => groupFavoritesByPrefecture(typeFilteredSpots),
    [typeFilteredSpots]
  );

  // 選択中の県が0件になったら自動で「全国」に戻す
  useEffect(() => {
    if (
      selectedPrefecture !== 'ALL' &&
      !prefGroups.some((g) => g.prefecture === selectedPrefecture)
    ) {
      if (onChangePrefecture) onChangePrefecture('ALL');
    }
  }, [selectedPrefecture, prefGroups, onChangePrefecture]);

  // 最終的に地図＆カードに表示するマイスポット一覧
  const filteredSpots = React.useMemo(() => {
    if (selectedPrefecture === 'ALL') return typeFilteredSpots;
    return typeFilteredSpots.filter((s) => s.prefecture === selectedPrefecture);
  }, [typeFilteredSpots, selectedPrefecture]);

  // 有効な座標を持つピンのみ（不正確な座標は描画しない）
  const mappableSpots = React.useMemo(
    () =>
      filteredSpots.filter(
        (spot) =>
          typeof spot.lat === 'number' &&
          typeof spot.lng === 'number' &&
          Number.isFinite(spot.lat) &&
          Number.isFinite(spot.lng)
      ),
    [filteredSpots]
  );

  const unlocatedCount = filteredSpots.length - mappableSpots.length;

  // カウント集計
  const counts = React.useMemo(() => {
    let visited = 0;
    let favorite = 0;
    let shrine = 0;
    let temple = 0;
    for (const s of enrichedSpots) {
      if (visitMap[s.id]?.visited) visited++;
      if (favoriteMap[s.id]) favorite++;
      if (s.type === 'shrine') shrine++;
      else temple++;
    }
    return {
      all: enrichedSpots.length,
      visited,
      favorite,
      shrine,
      temple
    };
  }, [enrichedSpots, visitMap, favoriteMap]);

  // 初回表示・フィルタ切替・県切替・位置補正完了時にピン全体が収まる位置へ自動フィット
  useEffect(() => {
    if (mappableSpots.length === 0) return;
    const sig = `${filterType}:${selectedPrefecture}:${favUnvisitedOnly}:${fitTrigger}:${manualFitCount}:${
      mappableSpots.length > 0 ? 'has' : 'empty'
    }`;
    if (lastFitSigRef.current === sig) return;
    lastFitSigRef.current = sig;

    setBoundsTarget({
      key: `${sig}:${Date.now()}`,
      coords: mappableSpots.map((s) => ({ lat: s.lat, lng: s.lng }))
    });
  }, [filterType, selectedPrefecture, favUnvisitedOnly, fitTrigger, manualFitCount, mappableSpots]);

  // カードからワンタップでお気に入り切替
  const handleToggleFav = async (e, spot) => {
    e.stopPropagation();
    const wasFav = Boolean(favoriteMap[spot.id]);
    await toggleFavoriteSpot({
      ...spot,
      id: spot.id,
      prefecture: resolveSpotPrefecture(spot)
    });
    emitToast(
      wasFav
        ? `「${spot.name}」をお気に入りから解除しました`
        : `★「${spot.name}」をお気に入りに追加しました`
    );
  };

  const handleSelectFilter = (nextFilter) => {
    if (onFilterChange) onFilterChange(nextFilter);
    setManualFitCount((c) => c + 1);
  };

  const handleSelectPref = (pref) => {
    if (onChangePrefecture) onChangePrefecture(pref);
    setManualFitCount((c) => c + 1);
  };

  return (
    <div className="relative w-full h-full flex flex-col overflow-hidden">
      {/* 上部フローティング：行った社寺・お気に入りフィルタ ＆ 都道府県クイック切替 */}
      <div className="absolute top-2 left-2.5 right-2.5 z-30 flex flex-col gap-1.5 pointer-events-none">
        {/* 1行目：マイスポット種別タブ */}
        <div className="pointer-events-auto flex items-center gap-1 bg-sumi/95 backdrop-blur-md p-1.5 rounded-2xl border-2 border-kin/70 shadow-xl overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => handleSelectFilter('all')}
            className={`px-2.5 py-1 rounded-xl text-[11px] font-serif font-bold whitespace-nowrap shrink-0 transition ${
              filterType === 'all'
                ? 'bg-shuiro text-washi shadow border border-kin/60'
                : 'text-washi/80 hover:text-washi'
            }`}
          >
            すべて({counts.all})
          </button>

          <button
            type="button"
            onClick={() => handleSelectFilter('visited')}
            className={`px-2.5 py-1 rounded-xl text-[11px] font-serif font-bold whitespace-nowrap shrink-0 flex items-center gap-1 transition ${
              filterType === 'visited'
                ? 'bg-kin text-sumi shadow'
                : 'text-washi/80 hover:text-washi'
            }`}
          >
            <CheckCircle2 className="w-3 h-3 shrink-0" />
            <span>参拝済({counts.visited})</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectFilter('favorite')}
            className={`px-2.5 py-1 rounded-xl text-[11px] font-serif font-bold whitespace-nowrap shrink-0 flex items-center gap-1 transition ${
              filterType === 'favorite'
                ? 'bg-amber-400 text-sumi shadow'
                : 'text-amber-300 hover:text-amber-200'
            }`}
          >
            <Star className="w-3 h-3 fill-current shrink-0" />
            <span>お気に入り({counts.favorite})</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectFilter('shrine')}
            className={`px-2 py-1 rounded-xl text-[11px] font-serif font-bold whitespace-nowrap shrink-0 flex items-center gap-1 transition ${
              filterType === 'shrine'
                ? 'bg-shuiro text-washi shadow'
                : 'text-washi/75 hover:text-washi'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-shuiro border border-washi/70 shrink-0" />
            <span>神社({counts.shrine})</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectFilter('temple')}
            className={`px-2 py-1 rounded-xl text-[11px] font-serif font-bold whitespace-nowrap shrink-0 flex items-center gap-1 transition ${
              filterType === 'temple'
                ? 'bg-tera text-washi shadow'
                : 'text-washi/75 hover:text-washi'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-tera border border-washi/70 shrink-0" />
            <span>寺院({counts.temple})</span>
          </button>
        </div>

        {/* 2行目：都道府県ワンタップ切替バー（登録がある県だけ表示） */}
        {prefGroups.length > 0 && (
          <div className="pointer-events-auto flex items-center gap-1.5 bg-washi/95 backdrop-blur-md px-2.5 py-1.5 rounded-2xl border border-kin/70 shadow-lg overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => handleSelectPref('ALL')}
              className={`px-2.5 py-0.5 rounded-full text-[10px] font-serif font-bold whitespace-nowrap shrink-0 transition border ${
                selectedPrefecture === 'ALL'
                  ? 'bg-sumi text-kin border-kin shadow-sm'
                  : 'bg-washi-dark text-sumi border-kin/40 hover:border-shuiro'
              }`}
            >
              全国({typeFilteredSpots.length})
            </button>

            {filterType === 'favorite' && (
              <button
                type="button"
                onClick={() => {
                  setFavUnvisitedOnly((v) => !v);
                  setManualFitCount((c) => c + 1);
                }}
                className={`px-2 py-0.5 rounded-full text-[10px] font-serif font-bold whitespace-nowrap shrink-0 transition border ${
                  favUnvisitedOnly
                    ? 'bg-shuiro text-washi border-shuiro shadow-sm'
                    : 'bg-washi text-sumi-muted border-washi-border'
                }`}
              >
                {favUnvisitedOnly ? '✓ 未参拝のみ' : '未参拝のみ'}
              </button>
            )}

            {prefGroups.map((grp) => {
              const active = selectedPrefecture === grp.prefecture;
              return (
                <button
                  key={grp.prefecture}
                  type="button"
                  onClick={() => handleSelectPref(grp.prefecture)}
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-serif font-bold whitespace-nowrap shrink-0 flex items-center gap-1 transition border ${
                    active
                      ? 'bg-shuiro text-washi border-shuiro shadow-sm'
                      : 'bg-washi-dark text-sumi border-kin/30 hover:border-shuiro'
                  }`}
                >
                  <span>{grp.prefecture}</span>
                  <span
                    className={`px-1 rounded-full text-[9px] font-sans font-black ${
                      active ? 'bg-kin text-sumi' : 'bg-sumi/10 text-sumi'
                    }`}
                  >
                    {grp.count}
                  </span>
                </button>
              );
            })}

            {isCoupleConnected && onQuickSyncCouple && (
              <button
                type="button"
                onClick={async () => {
                  if (isQuickSyncing) return;
                  setIsQuickSyncing(true);
                  try {
                    await onQuickSyncCouple();
                  } catch {
                    // ignore
                  } finally {
                    setIsQuickSyncing(false);
                  }
                }}
                className="ml-auto px-2 py-0.5 rounded-full bg-pink-600/90 hover:bg-pink-600 text-white text-[10px] font-serif font-bold whitespace-nowrap shrink-0 flex items-center gap-1 active:scale-95 transition"
                title="お二人の最新データを今すぐ同期"
              >
                <RefreshCw className={`w-2.5 h-2.5 ${isQuickSyncing ? 'animate-spin' : ''}`} />
                <span>{isQuickSyncing ? '同期中' : '共有更新'}</span>
              </button>
            )}
          </div>
        )}

        {/* 住所からの自動位置補正中バッジ / 座標未設定社寺の通知 */}
        {isRepairingCoords ? (
          <div className="self-center pointer-events-auto bg-sumi/90 text-washi text-[10px] px-3 py-1 rounded-full border border-kin/50 shadow-md flex items-center gap-1.5">
            <RefreshCw className="w-3 h-3 text-kin animate-spin" />
            <span>住所から正確なピン位置を確認・補正中...</span>
          </div>
        ) : unlocatedCount > 0 ? (
          <button
            type="button"
            onClick={onRepairCoordinates}
            className="self-center pointer-events-auto bg-amber-50/95 text-amber-900 text-[10px] font-serif font-bold px-3 py-1 rounded-full border border-amber-400 shadow flex items-center gap-1 active:scale-95 transition"
          >
            <AlertCircle className="w-3 h-3 text-amber-600 shrink-0" />
            <span>位置未設定が{unlocatedCount}件あります（タップで住所から補正）</span>
          </button>
        ) : null}
      </div>

      {/* 右端フローティングのコンパクト操作ボタン（現在地・地図切替・位置再補正） */}
      <div className="absolute right-2.5 top-28 z-20 flex flex-col gap-1.5 pointer-events-auto">
        <button
          type="button"
          onClick={onRecenterUser}
          title="現在地へ移動"
          className="w-8 h-8 rounded-full bg-washi/95 text-sumi border border-kin shadow-lg flex items-center justify-center active:scale-95 transition"
        >
          <Navigation className="w-3.5 h-3.5 text-shuiro" />
        </button>

        <button
          type="button"
          onClick={cycleTileStyle}
          title={`地図切替（現在: ${currentTile.label}）`}
          className="w-8 h-8 rounded-full bg-washi/95 text-sumi border border-kin shadow-lg flex items-center justify-center active:scale-95 transition"
        >
          <Layers className="w-3.5 h-3.5 text-sumi" />
        </button>

        {onRepairCoordinates && (
          <button
            type="button"
            onClick={onRepairCoordinates}
            disabled={isRepairingCoords}
            title="全社寺のピン位置を住所から再確認・補正"
            className="w-8 h-8 rounded-full bg-sumi/90 text-kin border border-kin/60 shadow-lg flex items-center justify-center active:scale-95 transition disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRepairingCoords ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {/* マップ本体（行ったことのある神社・お寺＆お気に入りのみ正確に表示） */}
      <div className="flex-1 w-full h-full">
        <MapContainer
          center={[userLocation.lat, userLocation.lng]}
          zoom={11}
          zoomControl={false}
          className="w-full h-full"
        >
          <TileLayer
            key={currentTile.id}
            attribution={currentTile.attribution}
            url={currentTile.url}
            maxZoom={20}
          />

          <MapController targetCoord={flyTarget} boundsTarget={boundsTarget} />

          {/* GPS測位済みの場合のみ現在地ブルーピンを表示 */}
          {!userLocation.isFallback &&
            Number.isFinite(userLocation.lat) &&
            Number.isFinite(userLocation.lng) && (
              <Marker position={[userLocation.lat, userLocation.lng]} icon={userLocationIcon} />
            )}

          {/* 行ったことのある社寺＆お気に入りのみの正確なカスタムピン */}
          {mappableSpots.map((spot) => {
            const visitRecord = visitMap[spot.id];
            const isSelected = selectedSpot?.id === spot.id;
            const isFavorite = Boolean(favoriteMap[spot.id]);
            return (
              <Marker
                key={spot.id}
                position={[spot.lat, spot.lng]}
                zIndexOffset={isSelected ? 500 : isFavorite ? 200 : 100}
                icon={createCustomSpotIcon(spot, visitRecord, isSelected, isFavorite)}
                eventHandlers={{
                  click: () => {
                    onSelectSpot(spot);
                  }
                }}
              />
            );
          })}
        </MapContainer>
      </div>

      {/* 未登録時の案内カード */}
      {enrichedSpots.length === 0 && (
        <div className="absolute inset-x-4 bottom-6 z-20 pointer-events-auto">
          <div className="rounded-2xl bg-washi/95 backdrop-blur-md border-2 border-kin p-4 shadow-2xl text-center space-y-1.5">
            <p className="font-serif font-bold text-sm text-sumi">
              まだ表示する神社・お寺がありません
            </p>
            <p className="text-[11px] text-sumi-muted leading-relaxed">
              右上の「＋追加」から参拝済みの御朱印を登録するか、「行きたい」タブでお気に入りを追加すると、正確な住所位置にピンが表示されます。
            </p>
          </div>
        </div>
      )}

      {/* 下部横スクロール：マイスポットカードリスト（折りたたみ可能） */}
      {filteredSpots.length > 0 && (
        <div className="absolute bottom-2.5 left-0 right-0 z-20 pointer-events-none flex flex-col items-center">
          <button
            type="button"
            onClick={() => setIsBottomCardsMinimized((prev) => !prev)}
            className="pointer-events-auto mb-1.5 px-3 py-1 rounded-full bg-sumi/90 text-kin border border-kin/50 shadow-lg text-[10px] font-serif font-bold flex items-center gap-1 active:scale-95 transition"
          >
            {isBottomCardsMinimized ? (
              <>
                <ChevronUp className="w-3 h-3" />
                <span>
                  {selectedPrefecture === 'ALL' ? '全国' : selectedPrefecture}の社寺カードを表示 (
                  {filteredSpots.length}件)
                </span>
              </>
            ) : (
              <>
                <ChevronDown className="w-3 h-3" />
                <span>カードをたたんで地図を広く見る</span>
              </>
            )}
          </button>

          {!isBottomCardsMinimized && (
            <div className="w-full flex items-stretch gap-2.5 overflow-x-auto no-scrollbar px-3 pb-0.5 pointer-events-auto">
              {filteredSpots.map((spot) => {
                const visitRecord = visitMap[spot.id];
                const isVisited = Boolean(visitRecord?.visited);
                const hasPhoto = Boolean(visitRecord?.photoDataUrl);
                const isFavorite = Boolean(favoriteMap[spot.id]);
                const isShrine = spot.type === 'shrine';
                const hasValidCoord =
                  typeof spot.lat === 'number' &&
                  typeof spot.lng === 'number' &&
                  Number.isFinite(spot.lat) &&
                  Number.isFinite(spot.lng);

                return (
                  <div
                    key={spot.id}
                    onClick={() => onSelectSpot(spot)}
                    className={`text-left shrink-0 w-56 rounded-2xl p-2.5 transition shadow-xl border backdrop-blur-md flex flex-col justify-between cursor-pointer ${
                      selectedSpot?.id === spot.id
                        ? 'bg-washi border-shuiro ring-2 ring-shuiro/40'
                        : 'bg-washi/95 border-kin/40 hover:border-kin'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1.5 mb-1">
                        <div className="flex items-center gap-1">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold text-washi ${
                              isShrine ? 'bg-shuiro' : 'bg-tera'
                            }`}
                          >
                            {isShrine ? '神社' : '寺院'}
                          </span>
                          {spot.prefecture && spot.prefecture !== '未分類' && (
                            <span className="px-1.5 py-0.5 rounded-full text-[9px] font-serif font-bold bg-kin/20 text-sumi border border-kin/40">
                              {spot.prefecture}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={(e) => handleToggleFav(e, spot)}
                            title={isFavorite ? 'お気に入り解除' : 'お気に入りに登録'}
                            className={`p-1 rounded-full border transition ${
                              isFavorite
                                ? 'bg-amber-400 text-sumi border-amber-600'
                                : 'bg-washi text-amber-500 border-kin/40 hover:bg-amber-50'
                            }`}
                          >
                            <Star className={`w-3 h-3 ${isFavorite ? 'fill-sumi text-sumi' : ''}`} />
                          </button>
                          {hasPhoto && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-kin-dark bg-kin/15 px-1.5 py-0.5 rounded">
                              <Camera className="w-3 h-3" />
                            </span>
                          )}
                          {isVisited && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-shuiro bg-shuiro/10 px-1.5 py-0.5 rounded border border-shuiro/30">
                              <CheckCircle2 className="w-3 h-3" /> 済
                            </span>
                          )}
                          <span className="text-[10px] font-medium text-sumi-muted whitespace-nowrap">
                            {userLocation?.isFallback || !hasValidCoord
                              ? ''
                              : spot.distanceLabel ||
                                (spot.distanceKm != null ? `${spot.distanceKm}km` : '')}
                          </span>
                        </div>
                      </div>

                      <h3 className="font-serif font-bold text-sm text-sumi truncate">
                        {spot.name}
                      </h3>
                    </div>

                    <div className="mt-1.5 pt-1.5 border-t border-washi-border flex items-center justify-between text-[10px] text-sumi-muted">
                      <span className="truncate flex items-center gap-0.5 max-w-[140px]">
                        <MapPin className="w-2.5 h-2.5 text-shuiro shrink-0" />
                        {hasValidCoord ? spot.address || '住所未設定' : '位置未設定（詳細で補正可）'}
                      </span>
                      <span className="text-shuiro font-serif font-bold shrink-0">
                        詳細 →
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
