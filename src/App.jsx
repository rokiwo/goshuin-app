import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Compass,
  BookOpen,
  MapPin,
  Sparkles,
  KeyRound,
  PlusCircle,
  Heart,
  HardDrive,
  Settings,
  Star,
  X,
  CheckCircle2,
  RefreshCw
} from 'lucide-react';
import { emitToast } from './utils/toast.js';
import { db, getPlaceId, extractPrefectureFromSpot, toFiniteCoord } from './db/database.js';
import { DEFAULT_CENTER, SEED_SPOTS } from './data/seedSpots.js';
import { fetchNearbyWorshipSpots, calculateDistanceKm } from './services/overpassApi.js';
import { calcDistanceMeters, formatDistanceLabel } from './services/shrineSearchService.js';
import { getGeminiApiKey } from './services/geminiService.js';
import {
  getSavedCouplePasscode,
  syncCoupleGoshuinData,
  syncCoupleIfConnectedThrottled
} from './services/coupleSyncService.js';
import MapView from './components/MapView.jsx';
import SpotBottomSheet from './components/SpotBottomSheet.jsx';
import AlbumView from './components/AlbumView.jsx';
import AiConciergeView from './components/AiConciergeView.jsx';
import AiSettingsModal from './components/AiSettingsModal.jsx';
import PastGoshuinModal from './components/PastGoshuinModal.jsx';
import CoupleSyncModal from './components/CoupleSyncModal.jsx';
import DataBackupModal from './components/DataBackupModal.jsx';
import ExitConfirmModal from './components/ExitConfirmModal.jsx';
import {
  BackHandlerProvider,
  useBackHandler,
  useBackHandlerContext
} from './contexts/BackHandlerContext.jsx';
import { isIOSDevice } from './utils/platform.js';

function AppContent({ activeTab, setActiveTab }) {
  const isIOS = React.useMemo(() => isIOSDevice(), []);

  // モーダル開閉ステート
  const [isAiModalOpen, setIsAiModalOpen] = useState(false);
  const [isAddPastModalOpen, setIsAddPastModalOpen] = useState(false);
  const [isCoupleModalOpen, setIsCoupleModalOpen] = useState(false);
  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [isSettingsMenuOpen, setIsSettingsMenuOpen] = useState(false);
  const [toastState, setToastState] = useState(null);
  const toastTimerRef = useRef(null);

  const [hasApiKey, setHasApiKey] = useState(() => Boolean(getGeminiApiKey()));
  const [isCoupleConnected, setIsCoupleConnected] = useState(() =>
    Boolean(getSavedCouplePasscode())
  );

  // 現在地座標（初期値は兵庫県明石市周辺フォールバック）
  const [userLocation, setUserLocation] = useState({
    lat: DEFAULT_CENTER.lat,
    lng: DEFAULT_CENTER.lng,
    isFallback: true
  });

  // 現在の検索中心座標
  const [searchCenter, setSearchCenter] = useState({
    lat: DEFAULT_CENTER.lat,
    lng: DEFAULT_CENTER.lng
  });

  // 地図移動ターゲット
  const [flyTarget, setFlyTarget] = useState({
    lat: DEFAULT_CENTER.lat,
    lng: DEFAULT_CENTER.lng,
    zoom: 12
  });

  // スポット一覧
  const [spots, setSpots] = useState(() =>
    SEED_SPOTS.map((s) => ({
      ...s,
      distanceKm: calculateDistanceKm(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng, s.lat, s.lng)
    })).sort((a, b) => a.distanceKm - b.distanceKm)
  );

  // 初期表示は「御朱印あり有力（＋参拝済・お気に入り）」のみをスッキリマッピング（検索・登録時は全国全社寺がヒット）
  const [filterType, setFilterType] = useState('goshuin');
  const [selectedFavPrefecture, setSelectedFavPrefecture] = useState('ALL');
  const [favFitTrigger, setFavFitTrigger] = useState(0);
  const [selectedSpot, setSelectedSpot] = useState(null);
  const [selectedEntryIdForSheet, setSelectedEntryIdForSheet] = useState('');
  const [pastModalDefaultBookId, setPastModalDefaultBookId] = useState('');
  const spotSheetCloseRef = useRef(null);
  const nearbyRequestIdRef = useRef(0);
  const [isLoadingOverpass, setIsLoadingOverpass] = useState(false);
  const [statusMessage, setStatusMessage] = useState(
    `主要御朱印社寺 ${SEED_SPOTS.length}件＋周辺検索中`
  );

  // ★戻るボタン連動ハンドラー登録（寺社詳細・各モーダル）
  // 寺社を選択した状態で閉じるを押さずに戻るを押した場合、寺社詳細が閉じてマップ画面に戻る（アプリは落ちない）
  useBackHandler({
    id: 'spot-detail-sheet',
    isOpen: Boolean(selectedSpot),
    onBack: () => {
      // 戻るボタンで閉じるときも SpotBottomSheet 内の未保存メモ自動保存を確実に経由する
      if (typeof spotSheetCloseRef.current === 'function') {
        spotSheetCloseRef.current();
      } else {
        setSelectedSpot(null);
        setSelectedEntryIdForSheet('');
      }
    },
    priority: 10
  });

  useBackHandler({
    id: 'backup-modal',
    isOpen: isBackupModalOpen,
    onBack: () => setIsBackupModalOpen(false),
    priority: 10
  });

  useBackHandler({
    id: 'add-past-modal',
    isOpen: isAddPastModalOpen,
    onBack: () => setIsAddPastModalOpen(false),
    priority: 10
  });

  useBackHandler({
    id: 'couple-modal',
    isOpen: isCoupleModalOpen,
    onBack: () => setIsCoupleModalOpen(false),
    priority: 10
  });

  useBackHandler({
    id: 'ai-settings-modal',
    isOpen: isAiModalOpen,
    onBack: () => setIsAiModalOpen(false),
    priority: 10
  });

  useBackHandler({
    id: 'settings-menu-sheet',
    isOpen: isSettingsMenuOpen,
    onBack: () => setIsSettingsMenuOpen(false),
    priority: 12
  });

  // グローバルトースト通知リスナー
  useEffect(() => {
    const handleToast = (ev) => {
      const detail = ev?.detail;
      if (!detail?.message) return;
      setToastState(detail);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => {
        setToastState(null);
      }, 2400);
    };
    window.addEventListener('goshuin-toast', handleToast);
    return () => {
      window.removeEventListener('goshuin-toast', handleToast);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // アプリ終了確認アナウンスの開閉ステート
  const { isExitConfirmOpen, setIsExitConfirmOpen } = useBackHandlerContext();

  // 検索半径（km）：5 / 10 / 15 / 20 から選択（前回の選択を記憶）
  const [searchRadiusKm, setSearchRadiusKm] = useState(() => {
    const saved = Number(localStorage.getItem('goshuin_search_radius_km'));
    return [5, 10, 15, 20].includes(saved) ? saved : 10;
  });

  // Dexie.js (IndexedDB) から参拝記録・実物御朱印帳・お気に入りをリアルタイム購読
  const visitRecords = useLiveQuery(() => db.visits.toArray(), [], []);
  const goshuinBooks = useLiveQuery(() => db.books.toArray(), [], []);
  const favoriteRecords = useLiveQuery(() => db.favorites.toArray(), [], []);

  // お気に入り社寺ID（spotId）をキーにした参照マップ
  const favoriteMap = React.useMemo(() => {
    const map = {};
    for (const fav of favoriteRecords || []) {
      map[fav.spotId] = fav;
    }
    return map;
  }, [favoriteRecords]);

  // レコードID（spotId）をキーにした参照マップ（同じ社寺の2枚目以降も個別に参照）
  const entryMap = React.useMemo(() => {
    const map = {};
    for (const rec of visitRecords || []) map[rec.spotId] = rec;
    return map;
  }, [visitRecords]);

  // 社寺ID（placeId）をキーにした参照マップ（visited:true を最優先し、未参拝レコードでの上書きを防止）
  const visitMap = React.useMemo(() => {
    const map = {};
    for (const rec of visitRecords || []) {
      const pid = getPlaceId(rec);
      const cur = map[pid];
      if (!cur) {
        map[pid] = rec;
      } else if (!cur.visited && rec.visited) {
        map[pid] = rec;
      } else if (cur.visited === rec.visited && rec.spotId === pid) {
        map[pid] = rec;
      }
    }
    return map;
  }, [visitRecords]);

  // 過去の御朱印・お気に入り登録済み社寺・夫婦共有で追加されたカスタム寺社もマップのピン一覧に統合し、常に最新の現在地（userLocation）からの正確な距離を再計算する
  const mergedSpots = React.useMemo(() => {
    const attachLiveDistance = (spotObj) => {
      const lat = toFiniteCoord(spotObj.lat);
      const lng = toFiniteCoord(spotObj.lng);
      if (lat === undefined || lng === undefined) return spotObj;
      const meters = calcDistanceMeters(userLocation.lat, userLocation.lng, lat, lng);
      return {
        ...spotObj,
        lat,
        lng,
        distanceMeters: meters,
        distanceKm: Math.round((meters / 1000) * 10) / 10,
        distanceLabel: formatDistanceLabel(meters)
      };
    };

    const updatedBaseSpots = spots.map(attachLiveDistance);
    const existingIds = new Set(updatedBaseSpots.map((s) => s.id));
    const customVisitedSpots = [];
    for (const rec of visitRecords || []) {
      const pid = getPlaceId(rec);
      const rLat = toFiniteCoord(rec.lat);
      const rLng = toFiniteCoord(rec.lng);
      if (rec.visited && !existingIds.has(pid) && rLat !== undefined && rLng !== undefined) {
        existingIds.add(pid);
        customVisitedSpots.push(
          attachLiveDistance({
            id: pid,
            name: rec.name,
            type: rec.type || 'shrine',
            denomination: rec.denomination || '参拝記録',
            address: rec.address || '',
            lat: rLat,
            lng: rLng,
            description: 'マイ御朱印帳に登録された参拝スポットです。',
            sampleGoshuin: rec.sampleGoshuin || [],
            hasGoshuin: true,
            goshuinConfidence: 'verified'
          })
        );
      }
    }

    const customFavoriteSpots = [];
    for (const fav of favoriteRecords || []) {
      const fLat = toFiniteCoord(fav.lat);
      const fLng = toFiniteCoord(fav.lng);
      if (fav.spotId && !existingIds.has(fav.spotId) && fLat !== undefined && fLng !== undefined) {
        existingIds.add(fav.spotId);
        customFavoriteSpots.push(
          attachLiveDistance({
            id: fav.spotId,
            name: fav.name,
            type: fav.type || 'shrine',
            denomination: fav.denomination || (fav.type === 'temple' ? '仏教（寺院）' : '神道（神社）'),
            address: fav.address || fav.prefecture || '',
            prefecture: fav.prefecture || '',
            lat: fLat,
            lng: fLng,
            description: `${fav.prefecture || ''}のお気に入りに登録された参拝スポットです。`,
            sampleGoshuin: fav.sampleGoshuin || [],
            hasGoshuin: true
          })
        );
      }
    }

    return [...updatedBaseSpots, ...customVisitedSpots, ...customFavoriteSpots];
  }, [spots, visitRecords, favoriteRecords, userLocation.lat, userLocation.lng]);

  // 選択中スポットにも常に最新の現在地からの距離を反映
  const liveSelectedSpot = React.useMemo(() => {
    if (!selectedSpot) return null;
    const sLat = toFiniteCoord(selectedSpot.lat);
    const sLng = toFiniteCoord(selectedSpot.lng);
    if (sLat === undefined || sLng === undefined) return selectedSpot;
    const meters = calcDistanceMeters(userLocation.lat, userLocation.lng, sLat, sLng);
    return {
      ...selectedSpot,
      lat: sLat,
      lng: sLng,
      distanceMeters: meters,
      distanceKm: Math.round((meters / 1000) * 10) / 10,
      distanceLabel: formatDistanceLabel(meters)
    };
  }, [selectedSpot, userLocation.lat, userLocation.lng]);

  const visitedCount = React.useMemo(
    () => (visitRecords || []).filter((r) => r.visited).length,
    [visitRecords]
  );

  // 起動時および画面復帰時に最新ServiceWorkerの即時適用＆夫婦クラウド同期を自動実行
  useEffect(() => {
    let onControllerChange = null;
    try {
      if ('serviceWorker' in navigator) {
        const hadController = Boolean(navigator.serviceWorker.controller);
        navigator.serviceWorker.getRegistrations().then((regs) => {
          regs.forEach((reg) => {
            reg.update();
            if (reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
        let refreshing = false;
        onControllerChange = () => {
          // 既に旧SWが制御中だったときの更新時のみリロード（初回アクセス二重ロードを防止）
          if (hadController && !refreshing) {
            refreshing = true;
            window.location.reload();
          }
        };
        navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      }
    } catch {
      // ignore
    }

    if (getSavedCouplePasscode()) {
      syncCoupleGoshuinData()
        .then((res) => {
          if (res.hasApiKeyNow) setHasApiKey(true);
        })
        .catch(() => {});
    }

    const handleForegroundSync = () => {
      if (document.visibilityState === 'visible' && getSavedCouplePasscode()) {
        syncCoupleIfConnectedThrottled(6000)
          .then((res) => {
            if (res?.hasApiKeyNow) setHasApiKey(true);
          })
          .catch(() => {});
      }
    };

    document.addEventListener('visibilitychange', handleForegroundSync);
    window.addEventListener('focus', handleForegroundSync);
    window.addEventListener('online', handleForegroundSync);

    const periodicTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && getSavedCouplePasscode()) {
        syncCoupleIfConnectedThrottled(25000).catch(() => {});
      }
    }, 45000);

    return () => {
      document.removeEventListener('visibilitychange', handleForegroundSync);
      window.removeEventListener('focus', handleForegroundSync);
      window.removeEventListener('online', handleForegroundSync);
      if (onControllerChange && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
      clearInterval(periodicTimer);
    };
  }, []);

  // お気に入りを使う画面（AIコース／地図のお気に入り絞込／御朱印帳）を開いた瞬間にも最新共有データを自動取得
  useEffect(() => {
    if (!isCoupleConnected) return;
    if (activeTab === 'concierge' || activeTab === 'album' || filterType === 'favorite') {
      syncCoupleIfConnectedThrottled(5000)
        .then((res) => {
          if (res?.hasApiKeyNow) setHasApiKey(true);
        })
        .catch(() => {});
    }
  }, [activeTab, filterType, isCoupleConnected]);

  const handleQuickSyncCouple = useCallback(async () => {
    if (!getSavedCouplePasscode()) return { ok: false, skipped: true };
    const res = await syncCoupleGoshuinData();
    if (res?.hasApiKeyNow) setHasApiKey(true);
    if (res?.ok) {
      emitToast(`共有データを最新にしました（${res.syncedAt}）`);
    } else {
      emitToast('共有同期をスキップしました', 'warn');
    }
    return res;
  }, []);

  const userLocationRef = useRef(userLocation);
  userLocationRef.current = userLocation;
  const hadRealGpsFixRef = useRef(false);

  // 指定座標から「指定半径」の神社・寺院をWikipedia Geosearch＋Overpass APIで並列検索（リクエストIDで追い越し競合を防止）
  const loadNearbySpots = useCallback(async (lat, lng, radiusKmArg) => {
    const reqId = ++nearbyRequestIdRef.current;
    const radiusKm =
      radiusKmArg || Number(localStorage.getItem('goshuin_search_radius_km')) || 10;
    setIsLoadingOverpass(true);
    setSearchCenter({ lat, lng });
    try {
      const curUser = userLocationRef.current;
      const result = await fetchNearbyWorshipSpots(
        lat,
        lng,
        radiusKm * 1000,
        curUser?.lat,
        curUser?.lng
      );
      if (reqId !== nearbyRequestIdRef.current) return;
      setSpots(result.spots);
      const goshuinCount = result.spots.filter((s) => s.hasGoshuin).length;
      setStatusMessage(
        `半径${radiusKm}km以内の御朱印有力 ${goshuinCount}件を表示中`
      );
    } catch {
      if (reqId !== nearbyRequestIdRef.current) return;
      setStatusMessage(`周辺取得エラー（登録・主要社寺を表示中）`);
    } finally {
      if (reqId === nearbyRequestIdRef.current) {
        setIsLoadingOverpass(false);
      }
    }
  }, []);

  // 検索半径の変更 → 現在の検索中心で即再検索
  const handleChangeRadius = (km) => {
    setSearchRadiusKm(km);
    localStorage.setItem('goshuin_search_radius_km', String(km));
    loadNearbySpots(searchCenter.lat, searchCenter.lng, km);
  };

  // 初回高速測位（Wi-Fi/基地局）＋高精度GPS継続追跡（watchPosition）で現在地ズレ・タイムアウトを防止
  useEffect(() => {
    if (!navigator.geolocation) {
      loadNearbySpots(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng);
      return;
    }

    let unmounted = false;

    const applyGpsFix = (pos) => {
      if (unmounted || !pos?.coords) return;
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const accuracy = pos.coords.accuracy || 999;
      if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) {
        return;
      }

      const prev = userLocationRef.current;
      const movedMeters = prev?.isFallback
        ? Infinity
        : calcDistanceMeters(prev.lat, prev.lng, lat, lng);
      const improvedAccuracy = (prev?.accuracy || 9999) - accuracy > 40;

      if (!hadRealGpsFixRef.current) {
        hadRealGpsFixRef.current = true;
        const nextLoc = { lat, lng, accuracy, isFallback: false };
        userLocationRef.current = nextLoc;
        setUserLocation(nextLoc);
        setFlyTarget({ lat, lng, zoom: 13 });
        loadNearbySpots(lat, lng);
      } else if (movedMeters >= 25 || improvedAccuracy) {
        const nextLoc = { lat, lng, accuracy, isFallback: false };
        userLocationRef.current = nextLoc;
        setUserLocation(nextLoc);
      }
    };

    // 1. 屋内でも1秒以内に返る高速ネットワーク測位を先行実行
    navigator.geolocation.getCurrentPosition(
      applyGpsFix,
      () => {
        // 高精度watchPosition側とfallbackTimerで待機
      },
      {
        enableHighAccuracy: false,
        timeout: 4500,
        maximumAge: 120000
      }
    );

    // 2. 高精度GPSで移動中もリアルタイム追跡（6.5秒待っても両方失敗した時のみ初期中心を読み込む）
    const fallbackTimer = setTimeout(() => {
      if (!unmounted && !hadRealGpsFixRef.current) {
        loadNearbySpots(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng);
      }
    }, 6500);

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        clearTimeout(fallbackTimer);
        applyGpsFix(pos);
      },
      () => {
        // ネットワーク測位が進行中の場合があるため、即フォールバックせず fallbackTimer に委ねる
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 10000
      }
    );

    return () => {
      unmounted = true;
      clearTimeout(fallbackTimer);
      navigator.geolocation.clearWatch(watchId);
    };
  }, [loadNearbySpots]);

  // スポット選択時に地図をスムーズに移動してボトムシートを表示
  const handleSelectSpot = (spot, initialEntryId = '') => {
    setActiveTab('map');
    setSelectedSpot(spot);
    setSelectedEntryIdForSheet(initialEntryId || '');
    const lat = toFiniteCoord(spot?.lat);
    const lng = toFiniteCoord(spot?.lng);
    if (lat !== undefined && lng !== undefined) {
      setFlyTarget({
        lat,
        lng,
        zoom: 15
      });
    }
  };

  // 御朱印帳から社寺詳細を開く（2枚目以降も placeId に正規化しつつ初期タブを選択して開く）
  const handleOpenSpotDetailFromAlbum = (spot, initialEntryId = '') => {
    setSelectedSpot(spot);
    setSelectedEntryIdForSheet(initialEntryId || '');
  };

  // AIコース等から「指定県のお気に入りのみマップ表示」へジャンプ
  const handleShowPrefectureFavoritesOnMap = (prefecture) => {
    setSelectedSpot(null);
    setSelectedEntryIdForSheet('');
    setFlyTarget(null);
    setSelectedFavPrefecture(prefecture || 'ALL');
    setFilterType('favorite');
    setFavFitTrigger((n) => n + 1);
    setActiveTab('map');
  };

  // 現在地へ戻るボタン（タップ時に最新GPSを再測位して正確な現在地へ移動）
  const handleRecenterUser = () => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          hadRealGpsFixRef.current = true;
          const nextLoc = {
            lat,
            lng,
            accuracy: pos.coords.accuracy || 50,
            isFallback: false
          };
          userLocationRef.current = nextLoc;
          setUserLocation(nextLoc);
          setFlyTarget({ lat, lng, zoom: 14 });
          loadNearbySpots(lat, lng);
        },
        () => {
          const cur = userLocationRef.current;
          emitToast('現在地のGPS測位に失敗しました（位置情報許可をご確認ください）', 'warn');
          setFlyTarget({
            lat: cur.lat,
            lng: cur.lng,
            zoom: 13
          });
          loadNearbySpots(cur.lat, cur.lng);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
      );
      return;
    }
    const cur = userLocationRef.current;
    setFlyTarget({
      lat: cur.lat,
      lng: cur.lng,
      zoom: 13
    });
    loadNearbySpots(cur.lat, cur.lng);
  };

  return (
    <div className="min-h-screen w-full bg-sumi flex justify-center">
      <div className="w-full max-w-[430px] h-[100dvh] bg-washi flex flex-col shadow-2xl relative overflow-hidden border-x border-kin/20">
        {/* スリム1行和モダンヘッダー（地図の表示領域を最大化し、設定系は⚙メニューへ集約） */}
        <header className="bg-sumi text-washi px-3 pb-1.5 safe-top-header border-b border-kin/40 shrink-0 z-30">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-shuiro border border-kin flex items-center justify-center shadow-inner shrink-0">
                <span className="font-serif font-black text-xs text-washi">朱</span>
              </div>
              <div className="min-w-0">
                <h1 className="font-serif font-bold text-sm tracking-wider text-washi whitespace-nowrap leading-tight">
                  御朱印めぐり
                </h1>
                <p className="text-[9px] text-washi/70 flex items-center gap-0.5 truncate leading-tight">
                  <MapPin className="w-2.5 h-2.5 text-shuiro shrink-0" />
                  <span className="truncate">{statusMessage}</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setIsAddPastModalOpen(true)}
                className="py-1.5 px-2.5 rounded-xl bg-shuiro border border-kin/70 text-washi text-[11px] font-serif font-bold flex items-center gap-1 active:scale-95 transition shadow whitespace-nowrap"
                title="過去の御朱印を写真・日付・場所で登録"
              >
                <PlusCircle className="w-3.5 h-3.5 text-kin shrink-0" />
                <span>追加</span>
              </button>

              <button
                type="button"
                onClick={() => setIsSettingsMenuOpen(true)}
                className="relative py-1.5 px-2.5 rounded-xl bg-sumi-light border border-kin/50 text-washi text-[11px] font-serif font-bold flex items-center gap-1 active:scale-95 transition shadow whitespace-nowrap"
                title="夫婦共有・AI設定・データ移行"
              >
                <Settings className="w-3.5 h-3.5 text-kin shrink-0" />
                <span>設定</span>
                {isCoupleConnected && (
                  <span
                    className="w-2 h-2 rounded-full bg-pink-400 border border-sumi absolute -top-0.5 -right-0.5"
                    title="夫婦共有オン"
                  />
                )}
              </button>
            </div>
          </div>
        </header>

        {/* メインコンテンツ領域 */}
        <main className="flex-1 relative overflow-hidden">
          {activeTab === 'map' && (
            <MapView
              userLocation={userLocation}
              searchCenter={searchCenter}
              spots={mergedSpots}
              visitMap={visitMap}
              favoriteMap={favoriteMap}
              selectedSpot={selectedSpot}
              onSelectSpot={handleSelectSpot}
              onFlyToSpot={handleSelectSpot}
              filterType={filterType}
              onFilterChange={setFilterType}
              selectedFavPrefecture={selectedFavPrefecture}
              onChangeFavPrefecture={setSelectedFavPrefecture}
              favFitTrigger={favFitTrigger}
              isLoading={isLoadingOverpass}
              onRefreshNearby={() => loadNearbySpots(searchCenter.lat, searchCenter.lng)}
              onSearchMapCenter={(lat, lng) => loadNearbySpots(lat, lng)}
              flyTarget={flyTarget}
              onRecenterUser={handleRecenterUser}
              searchRadiusKm={searchRadiusKm}
              onChangeRadius={handleChangeRadius}
              isCoupleConnected={isCoupleConnected}
              onQuickSyncCouple={handleQuickSyncCouple}
            />
          )}

          {activeTab === 'concierge' && (
            <AiConciergeView
              userLocation={userLocation}
              spots={mergedSpots}
              favorites={favoriteRecords || []}
              visitMap={visitMap}
              onSelectSpotOnMap={handleSelectSpot}
              onShowPrefectureFavoritesOnMap={handleShowPrefectureFavoritesOnMap}
              onOpenAiSettings={() => setIsAiModalOpen(true)}
              isCoupleConnected={isCoupleConnected}
              onQuickSyncCouple={handleQuickSyncCouple}
            />
          )}

          {activeTab === 'album' && (
            <AlbumView
              visitRecords={visitRecords || []}
              books={goshuinBooks || []}
              allSpots={mergedSpots}
              onSelectSpotOnMap={() => setActiveTab('map')}
              onOpenSpotDetail={handleOpenSpotDetailFromAlbum}
              onOpenAddPastModal={(bookId = '') => {
                setPastModalDefaultBookId(typeof bookId === 'string' ? bookId : '');
                setIsAddPastModalOpen(true);
              }}
              onOpenBackupModal={() => setIsBackupModalOpen(true)}
            />
          )}
        </main>

        {/* 画面下部の軽量トースト通知（お気に入り追加・メモ保存・共有更新を即フィードバック） */}
        {toastState && (
          <div className="pointer-events-none fixed bottom-20 left-1/2 -translate-x-1/2 z-[1400] w-max max-w-[90vw] animate-slide-up">
            <div className="px-3.5 py-2 rounded-full bg-sumi/95 text-washi border border-kin/70 shadow-2xl flex items-center gap-1.5 text-xs font-serif font-bold backdrop-blur-md">
              <CheckCircle2 className="w-3.5 h-3.5 text-kin shrink-0" />
              <span>{toastState.message}</span>
            </div>
          </div>
        )}

        {/* 下部タブバー（シンプル3タブ：探す / 行きたい / 御朱印帳） */}
        <nav
          className={`bg-sumi text-washi border-t border-kin/40 px-3 safe-bottom-nav shrink-0 z-30 ${
            isIOS ? 'pt-1.5' : 'pt-2'
          }`}
        >
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('map')}
              className={`flex items-center justify-center gap-1.5 py-2.5 rounded-2xl font-serif font-bold text-xs transition ${
                activeTab === 'map'
                  ? 'bg-shuiro text-washi shadow-md border border-kin/40'
                  : 'text-washi/70 hover:text-washi'
              }`}
            >
              <Compass className="w-4 h-4" />
              <span>探す</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('concierge')}
              className={`relative flex items-center justify-center gap-1.5 py-2.5 rounded-2xl font-serif font-bold text-xs transition ${
                activeTab === 'concierge'
                  ? 'bg-shuiro text-washi shadow-md border border-kin/40'
                  : 'text-washi/70 hover:text-washi'
              }`}
            >
              <Star className="w-4 h-4 text-amber-400 fill-amber-400/30" />
              <span>行きたい</span>
              {(favoriteRecords || []).length > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-sumi text-[10px] font-sans font-black">
                  {(favoriteRecords || []).length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('album')}
              className={`relative flex items-center justify-center gap-1.5 py-2.5 rounded-2xl font-serif font-bold text-xs transition ${
                activeTab === 'album'
                  ? 'bg-shuiro text-washi shadow-md border border-kin/40'
                  : 'text-washi/70 hover:text-washi'
              }`}
            >
              <BookOpen className="w-4 h-4" />
              <span>御朱印帳</span>
              {visitedCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-kin text-sumi text-[10px] font-sans font-black">
                  {visitedCount}
                </span>
              )}
            </button>
          </div>
        </nav>

        {/* ⚙ 設定ボトムメニュー（夫婦共有・AI設定・データ移行を集約） */}
        {isSettingsMenuOpen && (
          <div className="fixed inset-0 z-[1300] flex items-end justify-center">
            <div
              className="absolute inset-0 bg-black/50 backdrop-blur-[1px]"
              onClick={() => setIsSettingsMenuOpen(false)}
            />
            <div className="relative w-full max-w-[430px] rounded-t-3xl bg-washi border-t-2 border-kin shadow-2xl p-4 pb-6 space-y-3 animate-slide-up">
              <div className="flex items-center justify-between pb-2 border-b border-kin/30">
                <h2 className="font-serif font-black text-sm text-sumi flex items-center gap-1.5">
                  <Settings className="w-4 h-4 text-shuiro" />
                  アプリ設定・共有・移行
                </h2>
                <button
                  type="button"
                  onClick={() => setIsSettingsMenuOpen(false)}
                  className="p-1.5 rounded-xl bg-sumi/10 text-sumi active:scale-95 transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsSettingsMenuOpen(false);
                    setIsCoupleModalOpen(true);
                  }}
                  className="w-full p-3 rounded-2xl bg-washi-dark border border-kin/50 hover:border-pink-400 flex items-center justify-between gap-3 active:scale-[0.99] transition text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        isCoupleConnected
                          ? 'bg-[#b84a62] text-white'
                          : 'bg-pink-100 text-pink-600'
                      }`}
                    >
                      <Heart className={`w-4 h-4 ${isCoupleConnected ? 'fill-white' : ''}`} />
                    </div>
                    <div className="min-w-0">
                      <p className="font-serif font-bold text-xs text-sumi">
                        夫婦クラウド共有・同期
                      </p>
                      <p className="text-[10px] text-sumi-muted truncate">
                        {isCoupleConnected
                          ? '合言葉で接続中（お気に入り・御朱印帳を自動同期）'
                          : '合言葉を設定して2人のスマホで自動共有'}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                      isCoupleConnected
                        ? 'bg-pink-100 text-pink-700 border border-pink-300'
                        : 'bg-sumi/10 text-sumi-muted'
                    }`}
                  >
                    {isCoupleConnected ? '共有中' : '未設定'}
                  </span>
                </button>

                {isCoupleConnected && (
                  <button
                    type="button"
                    onClick={async () => {
                      setIsSettingsMenuOpen(false);
                      try {
                        await handleQuickSyncCouple();
                      } catch {
                        emitToast('同期に失敗しました。通信状況をご確認ください', 'warn');
                      }
                    }}
                    className="w-full py-2 px-3 rounded-xl bg-pink-50 border border-pink-300 text-pink-700 text-xs font-serif font-bold flex items-center justify-center gap-1.5 active:scale-95 transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>今すぐ夫婦データを手動同期する</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setIsSettingsMenuOpen(false);
                    setIsAiModalOpen(true);
                  }}
                  className="w-full p-3 rounded-2xl bg-washi-dark border border-kin/50 hover:border-kin flex items-center justify-between gap-3 active:scale-[0.99] transition text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-sumi text-kin flex items-center justify-center shrink-0">
                      <KeyRound className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-serif font-bold text-xs text-sumi">Gemini AI 設定</p>
                      <p className="text-[10px] text-sumi-muted truncate">
                        AIルート作成・御朱印鑑定のAPIキー設定
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                      hasApiKey
                        ? 'bg-kin/20 text-kin-dark border border-kin'
                        : 'bg-sumi/10 text-sumi-muted'
                    }`}
                  >
                    {hasApiKey ? '設定済' : '未設定'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsSettingsMenuOpen(false);
                    setIsBackupModalOpen(true);
                  }}
                  className="w-full p-3 rounded-2xl bg-washi-dark border border-kin/50 hover:border-kin flex items-center justify-between gap-3 active:scale-[0.99] transition text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                      <HardDrive className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-serif font-bold text-xs text-sumi">
                        データ移行・バックアップ
                      </p>
                      <p className="text-[10px] text-sumi-muted truncate">
                        機種変更用のファイル書き出し・復元
                      </p>
                    </div>
                  </div>
                  <span className="text-[10px] text-sumi-muted shrink-0">開く →</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {liveSelectedSpot && (
          <SpotBottomSheet
            key={liveSelectedSpot.id}
            spot={liveSelectedSpot}
            initialEntryId={selectedEntryIdForSheet}
            closeActionRef={spotSheetCloseRef}
            userLocation={userLocation}
            visitRecord={visitMap[liveSelectedSpot.id] || null}
            favoriteRecord={favoriteMap[liveSelectedSpot.id] || null}
            allVisits={visitRecords || []}
            books={goshuinBooks || []}
            onClose={() => {
              setSelectedSpot(null);
              setSelectedEntryIdForSheet('');
            }}
            onSaved={() => {}}
            onOpenAiSettings={() => setIsAiModalOpen(true)}
          />
        )}

        <PastGoshuinModal
          isOpen={isAddPastModalOpen}
          onClose={() => {
            setIsAddPastModalOpen(false);
            setPastModalDefaultBookId('');
          }}
          defaultBookId={pastModalDefaultBookId}
          allSpots={mergedSpots}
          books={goshuinBooks || []}
          userLocation={userLocation}
          onRegistered={() => setActiveTab('album')}
          onOpenAiSettings={() => setIsAiModalOpen(true)}
        />

        <CoupleSyncModal
          isOpen={isCoupleModalOpen}
          onClose={() => setIsCoupleModalOpen(false)}
          onSyncSuccess={(res) => {
            setIsCoupleConnected(!res.disconnected);
            if (res.hasApiKeyNow) setHasApiKey(true);
          }}
        />

        <AiSettingsModal
          isOpen={isAiModalOpen}
          onClose={() => setIsAiModalOpen(false)}
          onUpdated={(hasKey) => setHasApiKey(hasKey)}
        />

        <DataBackupModal
          isOpen={isBackupModalOpen}
          onClose={() => setIsBackupModalOpen(false)}
          totalVisits={visitedCount}
          totalBooks={(goshuinBooks || []).length}
          onImportSuccess={() => {
            setIsCoupleConnected(Boolean(getSavedCouplePasscode()));
            setHasApiKey(Boolean(getGeminiApiKey()));
            setActiveTab('album');
          }}
        />

        {/* どこからでもアプリを終了しようとした際に表示される確認アナウンス */}
        <ExitConfirmModal
          isOpen={isExitConfirmOpen}
          onClose={() => setIsExitConfirmOpen(false)}
        />
      </div>
    </div>
  );
}

/**
 * アプリのルートエントリーコンポーネント
 * 戻るボタン集中管理プロバイダー（BackHandlerProvider）で全体をラップ
 */
export default function App() {
  const [activeTab, setActiveTab] = useState('map');

  return (
    <BackHandlerProvider activeTab={activeTab} setActiveTab={setActiveTab}>
      <AppContent activeTab={activeTab} setActiveTab={setActiveTab} />
    </BackHandlerProvider>
  );
}
