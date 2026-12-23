/**
 * 동일 확장 프로그램 오리진(사이드패널 ↔ 새 탭 remix.html ↔ 다중 창) 간
 * IndexedDB(cards · history · assets) 변경 알림을 실시간 중계하는 BroadcastChannel 버스.
 * BroadcastChannel 미지원 환경에서는 안전하게 no-op으로 폴백한다.
 */

export type RemixSyncScope = 'cards' | 'history' | 'all';

export interface RemixSyncMessage {
  type: 'remix-idb-changed';
  scope: RemixSyncScope;
  senderId: string;
  ts: number;
}

export interface RemixSyncBusLike {
  publish(scope: RemixSyncScope): void;
  subscribe(listener: (scope: RemixSyncScope) => void): () => void;
  close(): void;
}

export const REMIX_SYNC_CHANNEL_NAME = 'booruTagExtractor.remix.sync.v1';

function createSenderId(): string {
  return `ctx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class BroadcastRemixSyncBus implements RemixSyncBusLike {
  private readonly senderId = createSenderId();
  private readonly listeners = new Set<(scope: RemixSyncScope) => void>();
  private channel: BroadcastChannel | null = null;

  constructor(channelName = REMIX_SYNC_CHANNEL_NAME) {
    if (typeof BroadcastChannel === 'function') {
      try {
        this.channel = new BroadcastChannel(channelName);
        this.channel.addEventListener('message', this.handleMessage);
      } catch {
        this.channel = null;
      }
    }
  }

  private readonly handleMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<RemixSyncMessage> | null;
    if (!data || data.type !== 'remix-idb-changed') return;
    if (data.senderId === this.senderId) return;
    const scope: RemixSyncScope =
      data.scope === 'cards' || data.scope === 'history' || data.scope === 'all'
        ? data.scope
        : 'all';
    for (const listener of this.listeners) {
      try {
        listener(scope);
      } catch {
        // 개별 리스너 오류가 다른 구독자를 막지 않도록 격리
      }
    }
  };

  publish(scope: RemixSyncScope): void {
    if (!this.channel) return;
    const msg: RemixSyncMessage = {
      type: 'remix-idb-changed',
      scope,
      senderId: this.senderId,
      ts: Date.now(),
    };
    try {
      this.channel.postMessage(msg);
    } catch {
      // 닫힌 채널·직렬화 오류 무시
    }
  }

  subscribe(listener: (scope: RemixSyncScope) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.listeners.clear();
    if (this.channel) {
      this.channel.removeEventListener('message', this.handleMessage);
      try {
        this.channel.close();
      } catch {
        // 무시
      }
      this.channel = null;
    }
  }
}

/** 단위 테스트에서 다중 창 동기화를 결정적으로 재현하기 위한 인메모리 브로커 */
export class InMemoryRemixSyncHub {
  private readonly members = new Map<string, Set<(scope: RemixSyncScope) => void>>();

  createBus(): RemixSyncBusLike {
    const senderId = createSenderId();
    const listeners = new Set<(scope: RemixSyncScope) => void>();
    this.members.set(senderId, listeners);

    return {
      publish: (scope: RemixSyncScope) => {
        for (const [id, peerListeners] of this.members) {
          if (id === senderId) continue;
          for (const fn of peerListeners) fn(scope);
        }
      },
      subscribe: (listener: (scope: RemixSyncScope) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      close: () => {
        listeners.clear();
        this.members.delete(senderId);
      },
    };
  }
}
