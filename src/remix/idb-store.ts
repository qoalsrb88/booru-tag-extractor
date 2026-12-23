/**
 * IndexedDB 기반 리믹스 저장소 어댑터 (재료 카드 · 분기 히스토리 · 이미지 에셋 Blob)
 * IndexedDB 미지원 환경(단위 테스트 / 데모 미리보기)에서는 메모리 저장소로 안전 폴백한다.
 */
import type { HistoryNode, MaterialCard, RemixStore } from '../remix-core';

const DB_NAME = 'booruTagExtractor.remix.v1';
const DB_VERSION = 1;
const STORE_CARDS = 'cards';
const STORE_HISTORY = 'history';
const STORE_ASSETS = 'assets';

export interface StoredRemixAsset {
  id: string;
  mimeType: string;
  dataUrl: string;
  byteLength: number;
  createdAt: number;
}

export interface ExtendedRemixStore extends RemixStore {
  saveCardWithAssets(card: MaterialCard, assets: readonly StoredRemixAsset[]): Promise<void>;
  saveAsset(asset: StoredRemixAsset): Promise<void>;
  getAsset(id: string): Promise<StoredRemixAsset | null>;
  deleteAsset(id: string): Promise<void>;
  clearAll(): Promise<void>;
  isUsingMemoryFallback(): boolean;
}

/** 테스트·데모 미리보기용 경량 인메모리 저장소 */
export class MemoryRemixStore implements ExtendedRemixStore {
  private readonly cards = new Map<string, MaterialCard>();
  private readonly history = new Map<string, HistoryNode>();
  private readonly assets = new Map<string, StoredRemixAsset>();

  isUsingMemoryFallback(): boolean {
    return false;
  }

  async loadCards(): Promise<MaterialCard[]> {
    return Array.from(this.cards.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  async saveCard(card: MaterialCard): Promise<void> {
    this.cards.set(card.id, structuredClone(card));
  }

  async saveCardWithAssets(
    card: MaterialCard,
    assets: readonly StoredRemixAsset[],
  ): Promise<void> {
    for (const asset of assets) {
      this.assets.set(asset.id, { ...asset });
    }
    this.cards.set(card.id, structuredClone(card));
  }

  async deleteCard(id: string): Promise<void> {
    const existing = this.cards.get(id);
    this.cards.delete(id);
    if (existing?.thumbAssetId) this.assets.delete(existing.thumbAssetId);
    if (existing?.sourceImageAssetId) this.assets.delete(existing.sourceImageAssetId);
  }

  async loadHistory(): Promise<HistoryNode[]> {
    return Array.from(this.history.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  async saveHistoryNode(node: HistoryNode): Promise<void> {
    this.history.set(node.id, structuredClone(node));
  }

  async deleteHistoryNodes(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      this.history.delete(id);
    }
  }

  async saveAsset(asset: StoredRemixAsset): Promise<void> {
    this.assets.set(asset.id, { ...asset });
  }

  async getAsset(id: string): Promise<StoredRemixAsset | null> {
    return this.assets.get(id) ?? null;
  }

  async deleteAsset(id: string): Promise<void> {
    this.assets.delete(id);
  }

  async clearAll(): Promise<void> {
    this.cards.clear();
    this.history.clear();
    this.assets.clear();
  }
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 요청 실패'));
  });
}

function txComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 트랜잭션 실패'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 트랜잭션 중단'));
  });
}

/** 브라우저 IndexedDB 영속 저장소 (chrome.storage.local 10MB 제한과 독립) */
export class IndexedDbRemixStore implements ExtendedRemixStore {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly fallback = new MemoryRemixStore();
  private memoryFallbackActive = false;

  isUsingMemoryFallback(): boolean {
    return this.memoryFallbackActive;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      this.memoryFallbackActive = true;
      return Promise.resolve(null);
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_CARDS)) {
            db.createObjectStore(STORE_CARDS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_HISTORY)) {
            db.createObjectStore(STORE_HISTORY, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORE_ASSETS)) {
            db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => {
          this.memoryFallbackActive = false;
          resolve(req.result);
        };
        req.onerror = () => reject(req.error ?? new Error('IndexedDB 열기 실패'));
      });
    }
    return this.dbPromise.catch(() => {
      this.dbPromise = null;
      this.memoryFallbackActive = true;
      return null;
    });
  }

  async loadCards(): Promise<MaterialCard[]> {
    const db = await this.openDb();
    if (!db) return this.fallback.loadCards();
    const tx = db.transaction(STORE_CARDS, 'readonly');
    const items = (await idbRequest(tx.objectStore(STORE_CARDS).getAll())) as MaterialCard[];
    return items.sort((a, b) => a.createdAt - b.createdAt);
  }

  async saveCard(card: MaterialCard): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.saveCard(card);
    const tx = db.transaction(STORE_CARDS, 'readwrite');
    tx.objectStore(STORE_CARDS).put(card);
    await txComplete(tx);
  }

  /** 카드와 연관 이미지 에셋을 단일 IndexedDB 트랜잭션으로 원자 저장해 고아 에셋 잔류를 차단한다. */
  async saveCardWithAssets(
    card: MaterialCard,
    assets: readonly StoredRemixAsset[],
  ): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.saveCardWithAssets(card, assets);
    const tx = db.transaction([STORE_CARDS, STORE_ASSETS], 'readwrite');
    const assetsStore = tx.objectStore(STORE_ASSETS);
    for (const asset of assets) {
      assetsStore.put(asset);
    }
    tx.objectStore(STORE_CARDS).put(card);
    await txComplete(tx);
  }

  async deleteCard(id: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.deleteCard(id);
    const tx = db.transaction([STORE_CARDS, STORE_ASSETS], 'readwrite');
    const cardsStore = tx.objectStore(STORE_CARDS);
    const existing = (await idbRequest(cardsStore.get(id))) as MaterialCard | undefined;
    cardsStore.delete(id);
    const assetsStore = tx.objectStore(STORE_ASSETS);
    if (existing?.thumbAssetId) assetsStore.delete(existing.thumbAssetId);
    if (existing?.sourceImageAssetId) assetsStore.delete(existing.sourceImageAssetId);
    await txComplete(tx);
  }

  async loadHistory(): Promise<HistoryNode[]> {
    const db = await this.openDb();
    if (!db) return this.fallback.loadHistory();
    const tx = db.transaction(STORE_HISTORY, 'readonly');
    const items = (await idbRequest(tx.objectStore(STORE_HISTORY).getAll())) as HistoryNode[];
    return items.sort((a, b) => a.createdAt - b.createdAt);
  }

  async saveHistoryNode(node: HistoryNode): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.saveHistoryNode(node);
    const tx = db.transaction(STORE_HISTORY, 'readwrite');
    tx.objectStore(STORE_HISTORY).put(node);
    await txComplete(tx);
  }

  async deleteHistoryNodes(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await this.openDb();
    if (!db) return this.fallback.deleteHistoryNodes(ids);
    const tx = db.transaction(STORE_HISTORY, 'readwrite');
    const store = tx.objectStore(STORE_HISTORY);
    for (const id of ids) {
      store.delete(id);
    }
    await txComplete(tx);
  }

  async saveAsset(asset: StoredRemixAsset): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.saveAsset(asset);
    const tx = db.transaction(STORE_ASSETS, 'readwrite');
    tx.objectStore(STORE_ASSETS).put(asset);
    await txComplete(tx);
  }

  async getAsset(id: string): Promise<StoredRemixAsset | null> {
    const db = await this.openDb();
    if (!db) return this.fallback.getAsset(id);
    const tx = db.transaction(STORE_ASSETS, 'readonly');
    const item = (await idbRequest(tx.objectStore(STORE_ASSETS).get(id))) as
      | StoredRemixAsset
      | undefined;
    return item ?? null;
  }

  async deleteAsset(id: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.deleteAsset(id);
    const tx = db.transaction(STORE_ASSETS, 'readwrite');
    tx.objectStore(STORE_ASSETS).delete(id);
    await txComplete(tx);
  }

  async clearAll(): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback.clearAll();
    const tx = db.transaction([STORE_CARDS, STORE_HISTORY, STORE_ASSETS], 'readwrite');
    tx.objectStore(STORE_CARDS).clear();
    tx.objectStore(STORE_HISTORY).clear();
    tx.objectStore(STORE_ASSETS).clear();
    await txComplete(tx);
  }
}
