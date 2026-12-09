/**
 * Chrome Extension API (Manifest V3) & Web Locks API のテスト用インメモリモック
 */

type ListenerFn = (...args: any[]) => unknown | Promise<unknown>;

interface EventTargetMock {
  listeners: ListenerFn[];
  addListener(fn: ListenerFn): void;
  removeListener(fn: ListenerFn): void;
  emit(...args: unknown[]): Promise<unknown[]>;
}

export interface ChromeMockEnv {
  chromeMock: Record<string, unknown>;
  events: {
    onInstalled: EventTargetMock;
    onStartup: EventTargetMock;
    storageOnChanged: EventTargetMock;
    onAlarm: EventTargetMock;
    contextMenusOnClicked: EventTargetMock;
    onMessage: EventTargetMock;
  };
  createdMenus: Array<Record<string, unknown>>;
  badgeState: { text: string; color: string };
  createdAlarms: Array<Record<string, unknown>>;
  createdNotifications: Array<Record<string, unknown>>;
  getOpenedOptionsCount(): number;
  resetState(): void;
  waitForLocks(): Promise<void>;
}

function createEventTarget(): EventTargetMock {
  const listeners: ListenerFn[] = [];
  return {
    listeners,
    addListener(fn: ListenerFn) {
      listeners.push(fn);
    },
    removeListener(fn: ListenerFn) {
      const idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    },
    async emit(...args: unknown[]) {
      const results: unknown[] = [];
      for (const fn of [...listeners]) {
        results.push(await fn(...args));
      }
      return results;
    }
  };
}

export function installChromeMock(): ChromeMockEnv {
  const globalStore = globalThis as unknown as {
    __LINK_RELAY_CHROME_MOCK__?: ChromeMockEnv;
    chrome?: unknown;
  };

  if (globalStore.__LINK_RELAY_CHROME_MOCK__) {
    return globalStore.__LINK_RELAY_CHROME_MOCK__;
  }

  let storageData: Record<string, unknown> = {};
  const createdMenus: Array<Record<string, unknown>> = [];
  const badgeState = { text: '', color: '' };
  const createdAlarms: Array<Record<string, unknown>> = [];
  const createdNotifications: Array<Record<string, unknown>> = [];
  let openedOptionsCount = 0;

  const events = {
    onInstalled: createEventTarget(),
    onStartup: createEventTarget(),
    storageOnChanged: createEventTarget(),
    onAlarm: createEventTarget(),
    contextMenusOnClicked: createEventTarget(),
    onMessage: createEventTarget()
  };

  const chromeMock = {
    runtime: {
      lastError: null,
      onInstalled: events.onInstalled,
      onStartup: events.onStartup,
      onMessage: events.onMessage,
      getURL(path: string) {
        return `chrome-extension://test-extension-id/${path.replace(/^\//, '')}`;
      },
      async openOptionsPage() {
        openedOptionsCount++;
      },
      sendMessage<TRes = unknown>(message: unknown): Promise<TRes> {
        return new Promise((resolve) => {
          let handledAsync = false;
          for (const listener of events.onMessage.listeners) {
            const ret = listener(message, {}, (response: TRes) => {
              resolve(response);
            });
            if (ret === true) {
              handledAsync = true;
            }
          }
          if (!handledAsync) {
            resolve(undefined as TRes);
          }
        });
      }
    },

    storage: {
      onChanged: events.storageOnChanged,
      local: {
        async get(keys?: string | string[] | Record<string, unknown> | null) {
          if (keys == null) {
            return structuredClone(storageData);
          }
          if (typeof keys === 'string') {
            const out: Record<string, unknown> = {};
            if (keys in storageData) out[keys] = structuredClone(storageData[keys]);
            return out;
          }
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const k of keys) {
              if (k in storageData) out[k] = structuredClone(storageData[k]);
            }
            return out;
          }
          if (typeof keys === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, defaultVal] of Object.entries(keys)) {
              out[k] = k in storageData ? structuredClone(storageData[k]) : defaultVal;
            }
            return out;
          }
          return {};
        },
        async set(items: Record<string, unknown>) {
          const changes: Record<string, { oldValue?: unknown; newValue: unknown }> = {};
          for (const [k, newVal] of Object.entries(items)) {
            const clonedNew = structuredClone(newVal);
            const hasOld = k in storageData;
            changes[k] = {
              ...(hasOld ? { oldValue: structuredClone(storageData[k]) } : {}),
              newValue: clonedNew
            };
            storageData[k] = clonedNew;
          }
          await events.storageOnChanged.emit(changes, 'local');
        },
        async clear() {
          storageData = {};
        }
      }
    },

    contextMenus: {
      onClicked: events.contextMenusOnClicked,
      removeAll(callback?: () => void) {
        createdMenus.length = 0;
        if (callback) callback();
      },
      create(props: Record<string, unknown>, callback?: () => void) {
        createdMenus.push(structuredClone(props));
        if (callback) callback();
        return props.id;
      }
    },

    action: {
      async setBadgeText({ text }: { text: string }) {
        badgeState.text = text;
      },
      async setBadgeBackgroundColor({ color }: { color: string }) {
        badgeState.color = color;
      }
    },

    alarms: {
      onAlarm: events.onAlarm,
      async create(name: string, alarmInfo: Record<string, unknown>) {
        createdAlarms.push({ name, ...alarmInfo });
      }
    },

    notifications: {
      async create(id: string, options: Record<string, unknown>) {
        createdNotifications.push({ id, ...structuredClone(options) });
        return id;
      }
    }
  };

  globalStore.chrome = chromeMock;

  // Web Locks API の直列化モック
  const lockQueues = new Map<string, Promise<unknown>>();
  const locksMock = {
    request(name: string, callback: (lock: { name: string }) => Promise<unknown> | unknown) {
      const prev = lockQueues.get(name) || Promise.resolve();
      const next = prev.then(() => callback({ name }));
      lockQueues.set(
        name,
        next.catch(() => {})
      );
      return next;
    }
  };

  if (!globalThis.navigator) {
    Object.defineProperty(globalThis, 'navigator', {
      value: { locks: locksMock },
      configurable: true,
      writable: true
    });
  } else {
    Object.defineProperty(globalThis.navigator, 'locks', {
      value: locksMock,
      configurable: true,
      writable: true
    });
  }

  const api: ChromeMockEnv = {
    chromeMock,
    events,
    createdMenus,
    badgeState,
    createdAlarms,
    createdNotifications,
    getOpenedOptionsCount() {
      return openedOptionsCount;
    },
    resetState() {
      storageData = {};
      createdMenus.length = 0;
      badgeState.text = '';
      badgeState.color = '';
      createdAlarms.length = 0;
      createdNotifications.length = 0;
      openedOptionsCount = 0;
    },
    async waitForLocks() {
      await Promise.all([...lockQueues.values()]);
    }
  };

  globalStore.__LINK_RELAY_CHROME_MOCK__ = api;
  return api;
}
